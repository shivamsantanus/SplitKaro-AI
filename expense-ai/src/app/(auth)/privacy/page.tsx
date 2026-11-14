import Link from "next/link"
import { Shield } from "lucide-react"

export const metadata = {
  title: "Privacy Policy — SplitKaro AI",
  description: "How SplitKaro AI collects, uses, and protects your data, and how to delete your account.",
}

type Section = {
  id?: string
  title: string
  content: { subtitle: string; text: string }[]
}

const sections: Section[] = [
  {
    title: "Information We Collect",
    content: [
      {
        subtitle: "Account Information",
        text: "When you sign in with Google, on the website or in the app, we receive your name and email address. We store these to create and identify your SplitKaro account. We do not receive or store your Google password or profile photo. Your name and email are visible to the members of groups you belong to and to the people you share individual payments with.",
      },
      {
        subtitle: "Expense & Group Data",
        text: "We store the groups you create or join, the expenses, splits and payments recorded in them, your individual payments with friends, your personal income and expense entries, the names of guests you add for people without an account, and an activity history of these changes. This is the core data needed to provide the service.",
      },
      {
        subtitle: "UPI ID",
        text: "If you add a UPI ID so that others can pay you, we store it with your account. A UPI ID is personal payment data: we never log it, never put it in notifications, and show it only to the people who need it to pay you (see “UPI Payments” below). You can change or remove it at any time on the Me page or the app's Me tab.",
      },
      {
        subtitle: "Bot Identifiers",
        text: "If you link the Telegram or WhatsApp bot, we store your Telegram chat ID or WhatsApp phone number to associate bot messages with your account. We do not share these with any third party.",
      },
      {
        subtitle: "App Sign-in Sessions",
        text: "When you sign in on the Android or iOS app, we keep a sign-in session for that phone: the platform (Android or iOS), the phone's model name, and when the session was created and last used. Refresh tokens are stored on our servers only as one-way hashes. Signing out, or using “Sign out of all devices”, deletes the session.",
      },
      {
        subtitle: "Push Notification Token",
        text: "If you allow notifications in the app, we store your phone's Expo push token, its platform and the app's language, linked to your signed-in session, so we can send you notifications in your language. The token is deleted when you sign out on that phone.",
      },
      {
        subtitle: "Crash Reports",
        text: "If the app crashes or hits an unexpected error, it sends a crash report to Sentry: the error and stack trace, the phone's model, the operating system version and the app version. Crash reports do not contain your name, email, UPI ID, sign-in tokens or any identifier of your account, and never include screenshots or screen recordings.",
      },
      {
        subtitle: "Technical Data",
        text: "Like any website, our servers see your IP address when you connect. We use it only to rate-limit sign-in attempts (the counter expires after about a minute), and our hosting provider may keep it in short-lived request logs. We do not use analytics or advertising trackers on the website or in the app.",
      },
    ],
  },
  {
    title: "How We Use Your Information",
    content: [
      {
        subtitle: "Service Delivery",
        text: "Your data is used solely to operate SplitKaro AI — tracking expenses, managing group splits, recording settlements, sending notifications, and delivering bot responses.",
      },
      {
        subtitle: "Real-time Sync",
        text: "We use Redis to temporarily cache data and publish real-time updates across group members. Cached data is short-lived and not persisted beyond its TTL.",
      },
      {
        subtitle: "Notifications",
        text: "When someone adds, edits or deletes an expense or payment that involves you, adds you to or removes you from a group, or deletes a group you are in, the app can notify you, for example “Diya added Dinner, ₹1,200, in Goa Trip”. Notification text contains names, the group name, the description and the amount; it never contains email addresses or UPI IDs. You can turn notifications off at any time in your phone's settings.",
      },
      {
        subtitle: "AI Parsing",
        text: "When you describe an expense in your own words (typed, pasted, shared into the app or spoken), the text is sent to Google Gemini to turn it into amounts and categories. For group expenses, the display names of the group's members are sent with it so the right people can be picked; emails and account IDs are never sent. For personal insights, a monthly summary of your totals by category is sent. You always review the result before anything is saved.",
      },
      {
        subtitle: "No Advertising",
        text: "We do not show ads, sell your data, or use your data for advertising, profiling, or any purpose beyond operating the service.",
      },
    ],
  },
  {
    title: "Mobile App Features",
    content: [
      {
        subtitle: "Voice Input",
        text: "The microphone is used only while you tap Speak (or Voice Note) and stops when you stop, go quiet or leave the screen. Your speech is turned into text by your phone's own speech recognition service (Google's on Android, Apple's on iOS), which may process the audio on its servers under Google's or Apple's privacy terms. SplitKaro never receives or stores the audio; only the resulting text is sent to our server and to Google Gemini, exactly like typed text. On the website, voice input uses your browser's speech recognition in the same way.",
      },
      {
        subtitle: "App Lock",
        text: "App lock is optional and off by default. Your fingerprint, face or phone PIN is checked by your phone's operating system; nothing biometric ever leaves your device or reaches us, and the setting is stored only on your phone. While app lock is on, the app's content is hidden in the recent-apps screen.",
      },
      {
        subtitle: "Sharing Text into the App",
        text: "If you share text (for example a payment SMS) into SplitKaro, it only fills in the Paste a Message screen. Nothing is sent anywhere until you tap Parse, and you can close the screen without sending it.",
      },
      {
        subtitle: "UPI Payments",
        text: "When you pay someone, the app opens a standard upi://pay link in a UPI app you choose, filled with the receiver's UPI ID and name, the amount and a note naming the group. The payment happens entirely in your UPI app: no payment or bank data passes through SplitKaro, and we never learn whether a payment succeeded until you record it. Another member's UPI ID is shown to you only while you owe them money, so that you can pay them; people who don't owe you money never see yours.",
      },
      {
        subtitle: "Data on Your Phone",
        text: "The app keeps your sign-in tokens in the phone's secure storage (Android Keystore or iOS Keychain) and your preferences, such as language, theme and app lock, on the phone. This data is excluded from Android device backups.",
      },
      {
        subtitle: "App Updates",
        text: "The app downloads small updates from Expo's update service. To do so, Expo receives the app's version, the platform, the update channel and a random installation identifier that is not linked to your account.",
      },
    ],
  },
  {
    title: "Third-Party Services",
    content: [
      {
        subtitle: "Google Sign-In",
        text: "Sign-in is handled by Google (on Android, through the phone's Google accounts). We receive only your name, email and a confirmation that the email is verified, and do not access your Google contacts, Drive, or any other Google data.",
      },
      {
        subtitle: "Supabase (PostgreSQL)",
        text: "Your account and expense data is stored in a PostgreSQL database hosted on Supabase with encryption at rest.",
      },
      {
        subtitle: "Redis (RedisLabs)",
        text: "Used for caching, rate limits and real-time pub/sub. No sensitive personal data is stored permanently in Redis.",
      },
      {
        subtitle: "Vercel",
        text: "The website and the app's server are hosted on Vercel. Your requests are processed through Vercel's infrastructure.",
      },
      {
        subtitle: "Expo and Firebase Cloud Messaging",
        text: "Push notifications are sent through Expo's push service, which delivers them to Android phones through Google's Firebase Cloud Messaging and to iPhones through Apple's Push Notification service. They receive your push token and the notification text. App updates are also delivered by Expo.",
      },
      {
        subtitle: "Sentry",
        text: "Crash reports from the app are sent to Sentry, without any information that identifies you (see “Crash Reports” above).",
      },
      {
        subtitle: "Speech Recognition (Google, Apple)",
        text: "Voice input uses the speech recognition service built into your phone (or browser). Its provider's privacy policy applies to the audio.",
      },
      {
        subtitle: "Meta (WhatsApp Cloud API)",
        text: "If you use the WhatsApp bot, messages are routed through Meta's WhatsApp Cloud API. Meta's privacy policy applies to message transmission.",
      },
      {
        subtitle: "Telegram Bot API",
        text: "If you use the Telegram bot, messages are routed through Telegram's Bot API. Telegram's privacy policy applies to message transmission.",
      },
      {
        subtitle: "Google Gemini AI",
        text: "Expense descriptions you ask us to parse, and the summaries used for personal insights, are processed by Google's Gemini API (see “AI Parsing” above), and Google's Gemini API terms apply to that processing. We use Gemini's free tier, under which Google may use the text it receives to improve its products, and its reviewers may read it, so avoid putting information you consider sensitive into expense descriptions. Your email, UPI ID and account IDs are never sent.",
      },
      {
        subtitle: "Your UPI App",
        text: "When you choose to pay through a UPI app, that app and its bank handle the payment under their own terms. SplitKaro is not involved in the payment.",
      },
    ],
  },
  {
    title: "Data Security",
    content: [
      {
        subtitle: "Encryption",
        text: "Data is encrypted in transit via HTTPS/TLS, on the website and in the app. Database storage is encrypted at rest via Supabase.",
      },
      {
        subtitle: "Authentication",
        text: "On the website we use JWT-based sessions via NextAuth, stored in HTTP-only cookies that are never exposed to client-side scripts. In the app, short-lived access tokens are renewed with a refresh token that is kept in the phone's secure storage and rotated on every use.",
      },
      {
        subtitle: "No Password Storage",
        text: "We do not store passwords. Authentication is handled entirely through Google sign-in.",
      },
    ],
  },
  {
    id: "delete-account",
    title: "Deleting Your Account",
    content: [
      {
        subtitle: "In the App or on the Website",
        text: "Open the Me tab in the app, or the Me page at splitkaro.tristech.in/me, and choose Delete account. Deletion is possible only when all your balances are settled (₹0 with everyone else, in every group and in your individual payments), so that nobody is left owing money to an account that no longer exists. If a balance remains, settle it or record the payment first.",
      },
      {
        subtitle: "What Is Deleted",
        text: "Your account is anonymised straight away: your name is replaced with “Deleted user”; your email address, UPI ID and Telegram and WhatsApp links are removed; your app sign-in sessions and push notification tokens are deleted; your personal income and expense entries are deleted; and you leave every group. Groups in which everyone else is a guest, and individual payments only between you and your own guests, are deleted entirely. If you later sign in with the same Google account, you start with a new, empty account.",
      },
      {
        subtitle: "What Stays",
        text: "Expenses and payments you shared with other people stay in their groups and individual payments, so that their history and balances remain correct; they show “Deleted user” instead of your name. Activity entries written before the deletion may still contain the name you had at the time.",
      },
      {
        subtitle: "By Email",
        text: "If you cannot use the app or the website (for example, you lost access to your Google account), email splitkaro@tristech.in from the address on your account with the subject “Delete my account”. We will confirm the request and process it within 7 business days, with the same rules as above.",
      },
      {
        subtitle: "Deleting Some of Your Data",
        text: "Without deleting your account, you can remove your UPI ID on the Me page or the Me tab, delete your personal entries, unlink a bot by sending /unlink to it, and remove a phone's push token by signing out on it.",
      },
    ],
  },
  {
    title: "Data Retention",
    content: [
      {
        subtitle: "Account Data",
        text: "Your data is retained for as long as your account is active, until you delete your account as described above.",
      },
      {
        subtitle: "Bot Unlinking",
        text: "You can unlink the Telegram or WhatsApp bot at any time by sending /unlink in the respective bot. This immediately removes your bot identifier from our database.",
      },
      {
        subtitle: "Redis TTL",
        text: "Temporary bot session states (pending expenses, editing states) are automatically deleted within 2–5 minutes via Redis TTL.",
      },
      {
        subtitle: "Crash Reports and Backups",
        text: "Crash reports are deleted automatically at the end of Sentry's retention period. Copies of deleted data in our database provider's backups expire on the backup schedule.",
      },
    ],
  },
  {
    title: "Your Rights",
    content: [
      {
        subtitle: "Access and Correction",
        text: "You can view all your expenses and group data directly in SplitKaro, and change your name and UPI ID at any time.",
      },
      {
        subtitle: "Deletion",
        text: "You can delete your account yourself, or ask us to, as described in “Deleting Your Account”.",
      },
      {
        subtitle: "Portability",
        text: "You may request an export of your expense data in JSON or CSV format by contacting us.",
      },
      {
        subtitle: "Permissions",
        text: "You can withdraw the app's notification or microphone permission at any time in your phone's settings. The app keeps working without them.",
      },
    ],
  },
  {
    title: "Children",
    content: [
      {
        subtitle: "",
        text: "SplitKaro AI is meant for adults (18 and over), and we do not knowingly collect personal data from anyone younger. If you believe someone under 18 has created an account, contact us and we will delete it.",
      },
    ],
  },
  {
    title: "Changes to This Policy",
    content: [
      {
        subtitle: "",
        text: "We may update this Privacy Policy from time to time. We will notify users of material changes by updating the effective date below and, where appropriate, via the app. Continued use of SplitKaro AI after changes constitutes acceptance of the updated policy.",
      },
    ],
  },
  {
    title: "Contact",
    content: [
      {
        subtitle: "",
        text: "If you have questions about this Privacy Policy or wish to exercise your data rights, contact us at: splitkaro@tristech.in",
      },
    ],
  },
]

export default function PrivacyPage() {
  return (
    <div className="min-h-[calc(100vh-80px)] bg-background px-6 py-10">
      <div className="max-w-3xl mx-auto space-y-6">

        <div className="rounded-[2rem] bg-white border border-slate-200/70 shadow-xl overflow-hidden">
          <div className="px-6 py-10 sm:px-10 bg-gradient-to-br from-white via-slate-50 to-primary/5 border-b border-slate-100">
            <div className="w-16 h-16 bg-primary rounded-3xl flex items-center justify-center shadow-lg mb-5">
              <Shield className="w-8 h-8 text-white" />
            </div>
            <p className="text-[11px] font-black uppercase tracking-[0.28em] text-primary/70 mb-3">
              Legal
            </p>
            <h1 className="text-3xl sm:text-4xl font-bold text-slate-900">
              Privacy Policy
            </h1>
            <p className="mt-3 text-sm text-slate-500">
              Effective date: November 14, 2026
            </p>
            <p className="mt-4 text-sm sm:text-base text-slate-600 leading-relaxed">
              SplitKaro AI (&quot;we&quot;, &quot;our&quot;, &quot;us&quot;) is committed to protecting your privacy.
              This policy explains what information we collect, how we use it, and your rights
              regarding your data when you use SplitKaro AI at{" "}
              <span className="font-medium text-slate-800">splitkaro.tristech.in</span>, in our
              Android and iOS app, or via our Telegram and WhatsApp bots.
            </p>
          </div>

          <div className="divide-y divide-slate-100">
            {sections.map((section, i) => (
              <div key={section.title} id={section.id} className="px-6 py-7 sm:px-10 scroll-mt-6">
                <h2 className="text-base font-bold text-slate-900 mb-4">
                  {i + 1}. {section.title}
                </h2>
                <div className="space-y-4">
                  {section.content.map((item, j) => (
                    <div key={j}>
                      {item.subtitle && (
                        <p className="text-sm font-semibold text-slate-800 mb-1">
                          {item.subtitle}
                        </p>
                      )}
                      <p className="text-sm text-slate-600 leading-relaxed">
                        {item.text}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap gap-3 justify-center pb-6">
          <Link
            href="/terms"
            className="text-sm font-medium text-primary hover:underline"
          >
            Terms of Service
          </Link>
          <span className="text-slate-300">·</span>
          <Link
            href="/welcome"
            className="text-sm font-medium text-slate-500 hover:underline"
          >
            Back to Home
          </Link>
        </div>

      </div>
    </div>
  )
}
