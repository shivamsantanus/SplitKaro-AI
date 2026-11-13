# SplitKaro — store listing copy

Copy and answers for the Google Play and App Store listings (Phase 11). Both store accounts are
**not paid yet** (decision 2026-10-25), so nothing here has been entered in a console. When an
account is paid, follow `RELEASE.md` §2 and paste from here.

- Language: **English (India), `en-IN`** as the default listing on Play; **English (U.S.)** or
  **English (U.K.)** on the App Store (App Store Connect has no `en-IN` locale; pick one as primary).
- **Hindi and Odia listings are optional, later.** The app itself is in English, Hindi and Odia,
  so translated listings would help discovery. Play accepts `hi-IN` (Odia has no Play listing
  language; check the Console's list when the account exists). App Store Connect has Hindi; it has no
  Odia locale. Translations should get the same native-speaker review as the app strings.
- **Character counts** were measured with a script (Unicode code points, the way both consoles
  count; for the App Store keyword field, which Apple limits to 100 bytes, the text is plain ASCII,
  so characters = bytes). Line breaks count as one character each (LF). Each count is shown next to
  its limit. Re-measure after any edit:
  `python -c "import sys;print(len(sys.stdin.read().rstrip('\n')))" < snippet.txt`.
- Nothing in the copy names a competitor (both stores refuse that in metadata) or makes claims the
  app can't back up ("best", "#1", "secure banking", and so on).
- Facts behind the copy: the app's features as of Phase 10 plus Phase 11's account deletion; the
  privacy answers are in `PRIVACY_DECLARATIONS.md` and must match the policy at
  https://splitkaro.tristech.in/privacy.

---

## 1. Google Play

### 1.1 Main store listing

**App name** (limit 30) — **28 characters**

```text
SplitKaro AI: Split Expenses
```

The launcher label stays "SplitKaro AI" (`app.json` `name`). Play allows a short descriptive
suffix in the store title; if a reviewer objects to it as keyword stuffing, fall back to
`SplitKaro AI` (12).

**Short description** (limit 80) — **78 characters**

```text
Split bills with friends, settle up over UPI and track spending in your words.
```

**Full description** (limit 4000) — **2,210 characters**

```text
SplitKaro AI keeps shared money simple. Split bills with friends, flatmates and travel groups, see who owes whom at a glance, and settle up through your UPI app.

JUST SAY IT OR TYPE IT
Write "Dinner 1200 paid by Diya, split with Aarav and Meera", or tap Speak and say it. SplitKaro's AI turns your words into an expense with the amount, the people and a category. You check it before anything is saved.

GROUPS THAT STAY IN SYNC
• Create a group for a trip, a flat or an office lunch, and add members by email
• Add guests for people who don't use the app yet
• Equal or custom splits, worked out to the paisa
• Live updates: an expense added on the web or on another phone shows up within seconds
• Simplify debts, so the group settles with fewer payments
• A full activity history of who added, changed or settled what

SETTLE UP WITH UPI
• See exactly what you owe and to whom
• Pay with your UPI app: SplitKaro opens it with the amount and the receiver's UPI ID filled in
• Record the payment in one tap, and undo it if you made a mistake
• SplitKaro never handles your money: the payment happens in your own UPI app

TRACK YOUR OWN SPENDING TOO
• Log personal expenses and income, or paste a bank SMS and let the AI pull out the entries
• Share a message from any app into SplitKaro to add it
• Monthly totals, category breakdowns, a 6-month trend and short AI insights

MADE FOR INDIA
• Rupee amounts with lakh and crore grouping
• English, हिन्दी and ଓଡ଼ିଆ
• Light and dark themes with a choice of accent colours

PRIVATE BY DESIGN
• Sign in with Google: no new password to remember
• Optional app lock with your fingerprint, face or phone PIN
• No ads, and your data is never sold
• Your UPI ID is shown only to people who owe you money
• Delete your account in the app at any time once your balances are settled

Notifications tell you, in your language, when someone adds an expense or a payment that involves you, or adds you to a group.

SplitKaro AI also works on the web at splitkaro.tristech.in and with our Telegram and WhatsApp bots, and everything stays in sync between them.

SplitKaro AI is an expense-sharing tool. It is not a bank or a payment service, and it never holds or moves money.
```

Plain text on purpose: Play renders line breaks and the bullet character; uppercase lines stand in
for headings. No emojis.

### 1.2 Categorisation and contact details

| Field | Value | Note |
|---|---|---|
| App or game | App | |
| Category | **Finance** | Alternative: Productivity. Finance fits the money features and the settle-up flow; it also brings the Financial features declaration (§1.6). |
| Tags (up to 5, chosen from Play's list) | Candidates: *Budgeting*, *Expense tracker*, *Personal finance*, *Money management*, *Bill splitting* (if offered) | Play only allows tags from its own list, which changes; pick the closest five in Store presence > Store settings. |
| Email (required, public) | `splitkaro@tristech.in` | |
| Website | `https://splitkaro.tristech.in` | |
| Phone | leave empty | Optional. Personal accounts' contact details are public. |
| Privacy policy URL | `https://splitkaro.tristech.in/privacy` | Public page, no sign-in (the `proxy.ts` matcher doesn't cover it). |
| Account deletion URL (Data safety > Data deletion) | `https://splitkaro.tristech.in/privacy#delete-account` | The "Deleting Your Account" section: in-app and web deletion, what is kept, and the email fallback. Play requires that the page names the app/developer, the steps, and what is deleted or kept: it does all three. |

### 1.3 Content rating (IARC questionnaire)

Category to choose: **"All Other App Types"** (not a game, not a social/communication app; the
reference-tool and utility categories also fit, and give the same answers).

| Question (short form) | Answer | Reason |
|---|---|---|
| Violence, blood, gore | No | None. |
| Fear / horror | No | None. |
| Sexuality, nudity | No | None. |
| Crude humour, profanity | No | The app has no content of its own; user text is expense descriptions. |
| Controlled substances (drugs, alcohol, tobacco) | No | No depiction or promotion. "Drinks" can appear as a user's own expense description; that is user data, not app content. |
| Gambling, simulated gambling, real-money betting | No | Splitting bills is not wagering; no chance mechanics. |
| Does the app let users interact or exchange content? | **Yes** (judgement call) | Members of a group see each other's names and the expenses they add (free-text descriptions), and get notifications about them. There is no chat, no public profiles and no strangers: only people added by email to a group. Answering Yes adds the "Users Interact" descriptor but should not raise the rating. Answering No would be defensible too; Yes is the safer reading. |
| Does the app share the user's current physical location with other users? | No | The app never reads location. |
| Does the app allow purchases of digital goods? | No | No in-app purchases. |
| Is the app a web browser or search engine / unrestricted internet access? | No | |
| Does it contain user-generated content that is not moderated? | Limited: yes, within private groups | Same reasoning as "users interact". |

**Expected result:** IARC 3+ / PEGI 3 / ESRB Everyone, with the "Users Interact" descriptor.

### 1.4 Target audience and content

| Field | Answer | Reason / note |
|---|---|---|
| Target age groups | **18 and over** (recommended) | Judgement call. The Terms allow 13+, but a money-and-UPI app is aimed at adults, and choosing 13-17 brings Play's extra teen-audience checks with no benefit. Selecting any group under 13 would put the app under the Families policy, which it is not built for. |
| Could the app appeal to children? | No | No characters, games or child-oriented content. |
| Ads | **No, the app contains no ads** | No ad SDKs; the merged manifest has no `AD_ID` permission (check again on the release AAB, `RELEASE.md` §2.1). |
| App access | **All or some functionality is restricted** | Everything needs Google sign-in. Give Play's reviewers a dedicated Google test account (see §3, "Reviewer sign-in"). |
| Government app | No | |
| News app | No | |
| Health app | No | |
| COVID-19 contact tracing | No | |
| Data safety | See `PRIVACY_DECLARATIONS.md` §1 | |

### 1.5 Graphics (required unless marked optional)

| Asset | Spec | Source / status |
|---|---|---|
| App icon | **512 x 512** PNG, 32-bit with alpha, up to 1 MB. Play applies the mask and shadow; don't round the corners yourself. | From the existing icon (`mobile/assets/images/icon.png`, made from `expense-ai/assets`). Another Phase 11 agent generates the store assets; use its 512 output. |
| Feature graphic | **1024 x 500** JPEG or 24-bit PNG, **no alpha** | To make: brand green (`#16a34a`) background, the logo and "Split bills. Settle on UPI." Keep text inside the centre safe area; Play may crop the edges or overlay a play button. |
| Phone screenshots | **2-8** (aim for 4-8), JPEG or 24-bit PNG, each side 320-3840 px, the long side at most 2x the short side. For promotion in recommendations Play wants **at least 4 at 1080 px or more** on the short side (for example 1080 x 1920 portrait). | Take from a release (preview) build on a real phone with **test data only** (seeded users, made-up UPI IDs, no real names or emails). Suggested order: group with balances, Speak/Describe it with the AI draft, Settle with "Pay with a UPI app", Personal tab with insights, activity, Hindi or Odia screen, dark mode, app lock. Mask the status bar's notifications. |
| 7-inch and 10-inch tablet screenshots | optional | The app is phone-first (portrait only); skip, or the listing shows "designed for phones". |
| Promo video | optional | A YouTube URL; skip for now. |

### 1.6 Other declarations in App content

- **Financial features:** declare that the app **does not provide** any of the listed financial
  features (banking, loans, payments or money transfer, trading, insurance, crypto). Judgement call:
  SplitKaro records debts and opens the user's own UPI app with a `upi://pay` link, but it never
  initiates, processes or holds a payment. If Play insists on "payments", the honest description is
  "links to third-party UPI apps; no payment processing".
- **Advertising ID:** No (no `AD_ID` permission, no ad or analytics SDK).
- **Permissions declarations:** none of the restricted permissions (SMS, call log, all-files access,
  background location, exact alarms, accessibility) are used, so no extra forms. The permission list
  is in `PRIVACY_DECLARATIONS.md` §3.

---

## 2. App Store (iOS)

### 2.1 App information and version page

**Name** (limit 30) — **28 characters**

```text
SplitKaro AI: Split Expenses
```

**Subtitle** (limit 30) — **29 characters**

```text
Split bills, settle up on UPI
```

**Keywords** (limit 100 bytes, comma-separated, no spaces) — **95 characters (ASCII, = 95 bytes)**

```text
group,trip,roommate,flatmate,share,owe,debt,budget,tracker,money,khata,hisab,friends,Hindi,Odia
```

Words already in the name or subtitle (split, expenses, bills, settle, UPI, AI) are left out: Apple
indexes those anyway, and repeating them wastes the limit. No competitor names (guideline 2.3.7).

**Promotional text** (limit 170; can change without a review) — **164 characters**

```text
Say or type an expense and SplitKaro AI splits it for you. See who owes whom, settle up through your UPI app, and track your own spending in English, Hindi or Odia.
```

**Description** (limit 4000) — **2,178 characters**

```text
SplitKaro AI keeps shared money simple. Split bills with friends, flatmates and travel groups, see who owes whom at a glance, and settle up through your UPI app.

JUST SAY IT OR TYPE IT
Write "Dinner 1200 paid by Diya, split with Aarav and Meera", or tap Speak and say it. SplitKaro's AI turns your words into an expense with the amount, the people and a category. You check it before anything is saved.

GROUPS THAT STAY IN SYNC
• Create a group for a trip, a flat or an office lunch, and add members by email
• Add guests for people who don't use the app yet
• Equal or custom splits, worked out to the paisa
• Live updates: an expense added on the web or on another phone shows up within seconds
• Simplify debts, so the group settles with fewer payments
• A full activity history of who added, changed or settled what

SETTLE UP WITH UPI
• See exactly what you owe and to whom
• Copy the receiver's UPI ID and open PhonePe, Google Pay or Paytm in one tap
• Record the payment in one tap, and undo it if you made a mistake
• SplitKaro never handles your money: the payment happens in your own UPI app

TRACK YOUR OWN SPENDING TOO
• Log personal expenses and income, or paste a bank SMS and let the AI pull out the entries
• Share text from any app into SplitKaro to add it
• Monthly totals, category breakdowns, a 6-month trend and short AI insights

MADE FOR INDIA
• Rupee amounts with lakh and crore grouping
• English, हिन्दी and ଓଡ଼ିଆ
• Light and dark themes with a choice of accent colours

PRIVATE BY DESIGN
• No new password to remember
• Optional app lock with Face ID, Touch ID or your passcode
• No ads, no tracking, and your data is never sold
• Your UPI ID is shown only to people who owe you money
• Delete your account in the app at any time once your balances are settled

Notifications tell you, in your language, when someone adds an expense or a payment that involves you, or adds you to a group.

SplitKaro AI also works on the web at splitkaro.tristech.in and with our Telegram and WhatsApp bots, and everything stays in sync between them.

SplitKaro AI is an expense-sharing tool. It is not a bank or a payment service, and it never holds or moves money.
```

Differences from the Play text, on purpose: iOS opens the UPI apps bare (no pre-filled link; Phase 10),
so the UPI bullet says "copy and open"; app lock names Face ID/Touch ID; sign-in isn't named
("Sign in with Google" alone would contradict guideline 4.8, see §2.3).

**What's New** (first version): `First release of the SplitKaro AI app.`

### 2.2 Categories, age rating and URLs

| Field | Value | Note |
|---|---|---|
| Primary category | **Finance** | |
| Secondary category | Productivity | Optional. |
| Support URL (required) | `https://splitkaro.tristech.in/privacy` | Apple wants a page with a way to reach you; the policy's last section (Contact) has the email. A short support/contact line on `/about` would be friendlier; open item. |
| Marketing URL | `https://splitkaro.tristech.in/welcome` | Optional. |
| Privacy policy URL (required) | `https://splitkaro.tristech.in/privacy` | |
| Copyright | `2026 <publisher's legal name>` | Individual publisher (ACCOUNTS.md §5): the Apple account holder's legal name shows as the seller. |
| Price | Free | No in-app purchases. |
| Availability | India (start), others optional | UPI and ₹ make the app India-centric; the web works anywhere. |

**Age rating questionnaire** (App Store Connect > App Information > Age Rating):

| Question | Answer | Reason |
|---|---|---|
| Cartoon or fantasy violence; realistic violence; prolonged graphic violence | None | |
| Sexual content or nudity; graphic sexual content | None | |
| Profanity or crude humour | None | User-entered descriptions are visible only inside private groups. |
| Alcohol, tobacco or drug use or references | None | |
| Mature or suggestive themes; horror or fear themes | None | |
| Medical or treatment information | None | |
| Simulated gambling; contests | None | |
| Gambling (real money) | No | |
| Unrestricted web access | No | The app opens only its own website pages and UPI apps; no in-app browser. |
| User-generated content / messaging (newer questionnaire) | Yes, limited (judgement call) | Group members see each other's expense descriptions; no chat, no public content, members are added by email. If asked about moderation tools: group admins can remove members, and adders can delete their own entries. |
| Advertising | No | |
| Parental controls / age assurance | No | |

**Expected rating: 4+.** (If the user-generated-content answer raises it, 9+ or 12+ is still fine for this app; don't answer No just to keep 4+.)

### 2.3 App Review information

| Field | Value |
|---|---|
| Sign-in required | Yes |
| Demo account | A dedicated **Google** test account (see §3), username and password in the fields. Apple's reviewers then use "Continue with Google". |
| Contact | The account holder's name, phone and `splitkaro@tristech.in` |
| Notes | Below |

**Review notes** (draft; fill in the account details):

```text
SplitKaro AI is an expense-splitting app for groups in India. It never processes payments: "Pay" opens the user's own UPI app (PhonePe, Google Pay, Paytm) so the user can pay a friend, and the user then records the payment in SplitKaro.

Sign-in: tap Continue with Google and use the demo Google account provided above. The account belongs to a test group, "Demo Trip", with three other test members and sample expenses, so you can see balances, add an expense, record a payment and undo it.

Voice input (Speak) uses Apple's speech recognition; the microphone is used only while the Speak button is active. The text is sent to our server and to Google Gemini to turn it into an expense, and the user reviews it before saving.

Account deletion: Me tab > Delete account. It is available when all balances are settled; the demo account's balances can be settled from the group screen first.

If no UPI app is installed on the review device, the "Pay" buttons show a "no UPI app found" message; that is expected.
```

**Open item — Sign in with Apple (guideline 4.8, Login Services):** an app that offers a
third-party login (Google) must also offer an equivalent login option that limits collection to
name and email, lets the user keep their email private, and doesn't track them. In practice that
means **Sign in with Apple** on iOS. The app has no iOS sign-in at all yet (Phase 2 deferred iOS and
Sign in with Apple with the Apple account), so **an iOS submission is blocked until it is built**,
including the decision on Apple's private-relay emails (adding members by email can't find a relay
address; ACCOUNTS.md §2.3). The review notes and the "no new password" wording above assume it
exists by then.

---

## 3. Reviewer sign-in (both stores)

Both stores need a working login for their reviewers, and the app only has Google sign-in (dev
login is off in production by design: `ALLOW_DEV_LOGIN` plus a local database).

- Create a **dedicated Google account** for store review (for example `splitkaro.review@gmail.com`;
  a Workspace account on `tristech.in` also works). Turn off 2-Step Verification for it, or the
  reviewer can't sign in; give it a long random password, kept in a password manager, never in the
  repo.
- **This writes to the live database:** signing in creates a real `User` row on Supabase, and the
  demo group needs a few test members and expenses. That is the user's decision (live-data rule).
  Keep the demo data clearly fake (names like "Demo Aarav", made-up UPI IDs such as
  `demo.aarav@okaxis` that resolve to nobody) and confined to the demo accounts; never add real users
  to the demo group.
- The other demo members can be guests (placeholders) so only one Google account is needed.
- After review, keep the account: both stores re-review every update.
- Play's App access form and Apple's demo-account fields take the same credentials, plus the
  instructions in §2.3.
