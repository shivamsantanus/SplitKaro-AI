package com.splitkaro.googlecredential

import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.ClearCredentialException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialInterruptedException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

// Explicit codes: CodedException otherwise derives them from the class name, which R8 renames.
internal class GoogleCredentialException(code: String, message: String, cause: Throwable? = null) :
  CodedException(code, message, cause)

private val DEVELOPER_ERROR_10 = Regex("""(^|[\s:\[])10[\]:]""")

private val GOOGLE_ID_TOKEN_TYPES = setOf(
  GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL,
  GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_SIWG_CREDENTIAL,
)

// "Sign in with Google" through Android Credential Manager. Returns only the ID token, which
// the app exchanges with our backend at once; nothing is cached here.
class GoogleCredentialModule : Module() {
  // A double tap would otherwise start two overlapping account choosers.
  private val inFlight = AtomicBoolean(false)

  // The running getCredential call, so OnNewIntent can end it (see there).
  @Volatile private var pendingCall: Job? = null

  override fun definition() = ModuleDefinition {
    Name("GoogleCredential")

    // MainActivity is singleTask, so reopening the app from the launcher destroys every activity
    // above it. On Android 13 and below that includes the hidden activity hosting Google's
    // chooser, which never reports back, so getCredential would wait forever.
    OnNewIntent {
      pendingCall?.cancel()
    }

    // webClientId is the backend's WEB OAuth client: it becomes the token's audience.
    AsyncFunction("signInAsync") Coroutine { webClientId: String, nonce: String? ->
      if (webClientId.isBlank()) {
        throw GoogleCredentialException("ERR_INVALID_ARGUMENT", "webClientId must not be empty")
      }
      // The button flow always shows the account chooser and can add an account to the device.
      val option = GetSignInWithGoogleOption.Builder(webClientId)
        .apply { if (nonce != null) setNonce(nonce) }
        .build()
      val activity = appContext.currentActivity
        ?: throw GoogleCredentialException("ERR_NO_ACTIVITY", "No foreground Activity to host the sign-in UI")
      if (!inFlight.compareAndSet(false, true)) {
        throw GoogleCredentialException("ERR_IN_PROGRESS", "A Google sign-in is already in progress")
      }

      try {
        val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
        val response = try {
          withContext(Dispatchers.Main) {
            coroutineScope {
              val call = async { CredentialManager.create(activity).getCredential(activity, request) }
              pendingCall = call
              call.await()
            }
          }
        } catch (e: GetCredentialException) {
          throw toCodedException(e)
        } catch (e: CancellationException) {
          // Rethrows if this whole call was cancelled; otherwise OnNewIntent ended just the request.
          currentCoroutineContext().ensureActive()
          throw GoogleCredentialException("ERR_CANCELED", "The sign-in UI was closed when the app was reopened", e)
        }

        val credential = response.credential
        if (credential !is CustomCredential || credential.type !in GOOGLE_ID_TOKEN_TYPES) {
          throw GoogleCredentialException("ERR_UNEXPECTED_CREDENTIAL", "Unexpected credential type: ${credential.type}")
        }
        val idToken = try {
          GoogleIdTokenCredential.createFrom(credential.data).idToken
        } catch (e: GoogleIdTokenParsingException) {
          throw GoogleCredentialException("ERR_TOKEN_PARSING", "Could not parse the Google ID token response", e)
        }
        mapOf("idToken" to idToken)
      } finally {
        pendingCall = null
        inFlight.set(false)
      }
    }

    // Clears the provider's remembered account choice; it doesn't revoke anything.
    AsyncFunction("signOutAsync") Coroutine { ->
      val context = appContext.reactContext
        ?: throw GoogleCredentialException("ERR_NO_CONTEXT", "React context is not available")
      try {
        CredentialManager.create(context).clearCredentialState(ClearCredentialStateRequest())
      } catch (e: ClearCredentialException) {
        throw GoogleCredentialException("ERR_CLEAR_FAILED", "${e.type}: ${e.errorMessage ?: ""}", e)
      }
    }
  }

  // Play services reports an OAuth client mismatch (package, SHA-1 or client ID) only in the
  // message text: "[28444] Developer console is not set up correctly" on Android 14+, and
  // ApiException "10: ..." (DEVELOPER_ERROR) below that. Undocumented, so best effort.
  private fun isMisconfiguration(detail: String): Boolean {
    val text = detail.lowercase()
    return "28444" in text || "developer console" in text || DEVELOPER_ERROR_10.containsMatchIn(text)
  }

  private fun toCodedException(e: GetCredentialException): CodedException {
    val detail = e.errorMessage?.toString() ?: e.message ?: ""
    val code = when {
      isMisconfiguration(detail) -> "ERR_DEVELOPER_CONFIG"
      // Status 16 (CANCELED) covers both a real cancel ("[16] Cancelled by user.", seen on Android 16
      // with Play services 25 when backing out of the chooser) and "Account reauth failed." right
      // after picking an account, which is reported for an unregistered SHA-1 and when offline.
      // Only the text tells them apart, in either format ("[16] ..." on Android 14+, "16: ..." below).
      e is GetCredentialCancellationException && "reauth" in detail.lowercase() -> "ERR_ACCOUNT_REAUTH_FAILED"
      e is GetCredentialCancellationException -> "ERR_CANCELED"
      e is NoCredentialException -> "ERR_NO_CREDENTIAL"
      e is GetCredentialInterruptedException -> "ERR_INTERRUPTED"
      e is GetCredentialProviderConfigurationException -> "ERR_PROVIDER_MISSING"
      e is GetCredentialUnsupportedException -> "ERR_UNSUPPORTED"
      else -> "ERR_UNKNOWN"
    }
    return GoogleCredentialException(code, "${e.type}: $detail", e)
  }
}
