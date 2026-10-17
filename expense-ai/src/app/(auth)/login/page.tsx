import { isDevCredentialsEnabled } from "@/lib/auth";
import { LoginClient } from "./LoginClient";

// The dev-login opt-in and DB-host check are server-only env, so the server decides.
export default function LoginPage() {
  return <LoginClient devLoginEnabled={isDevCredentialsEnabled} />;
}
