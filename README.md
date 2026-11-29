# Watch Dog

A private, single-person time clock that runs entirely on your phone or computer. No account, no server, no internet needed after the first load.

## What it does

- **Clock in / clock out** with one big button, plus **Start/End Break** for unpaid breaks.
- **Notes on every entry**, typed or dictated.
- **Voice input**:
  - On the Clock screen, tap **Voice command** and say things like "clock in", "clock out at 4:30", "start break", "end break", "note finished the tile", or a whole entry like "yesterday 7 to 3:30 with a 30 minute lunch".
  - Every field in the add/edit form has a 🎤 button.
- **Forgiving manual entry**: type times however you like: `7`, `730`, `7:30a`, `7.30 pm`, `0730`, `17:30`, `half past seven`, `quarter to four`, `noon`, `now`. Dates can be `today`, `yesterday`, `fri`, `last monday`, `11/20`, `nov 20`, `the 20th`, `3 days ago`. Breaks can be `30`, `1:15`, `half hour`, `an hour`, `1 1/2 hours`. Or type or say it all in one line: `fri 630-3 half hour lunch note Johnson kitchen`. A preview line shows how it was understood before you save.
  - If you skip AM/PM, it guesses: clock-in times from 5 to 11 are morning and 12 to 4 are afternoon. Clock-out is the next matching time after clock-in, so overnight shifts work.
- **PTO**: tap **Use PTO** on the Timesheet (or say "used 8 hours PTO Friday") to log time off. Hours can be `8`, `7.5`, `7:30`, `half day` or `full day`. Your balance (starting balance in Settings + PTO earned from overtime − PTO used) shows on the Clock screen, in Reports and in PDFs. PTO hours are paid at your regular rate but do not count toward overtime or benefits.
- **Timesheet**: week-by-week view with daily totals, regular and overtime hours, and gross pay. Tap any entry to fix it, or tap ＋ on a day to add one.
- **Reports**: week, 2 weeks, month, quarter, year or a custom range, broken down by day, week or month.
- **PDF export** for any period, with a summary, totals table, every punch and its notes, and optional signature lines. **CSV export** for spreadsheets.
- **Settings**: name, employer, hourly rate, weekly overtime threshold, PTO earned per overtime hour (overtime is paid at the regular rate and banks PTO: 50 h = 50 h pay + 5 h PTO), week start day, punch rounding (5, 6 or 15 min), h:mm or decimal hours, 12 or 24-hour time.
- **Benefits deal tracking**: each week, coverage = hours worked ÷ full-coverage hours (40 by default), up to 100%. 40 h = fully covered, 20 h = half, 30 h = 75%. The Clock screen shows a coverage bar and how many hours you still need for full coverage. The Timesheet, Reports and PDFs show coverage week by week. Enter the benefits cost (per month or per week) in Settings to see the dollar split between employer and you. A week that spans two months counts in the month it starts in.
- **Photos on any day**: tap 📷 on a day in the Timesheet, or **Add photo to today** on the Clock screen. Use the camera or pick from your library. Tap a photo to add a caption (typed or dictated) or delete it. Photos are shrunk to about 1600 px and kept on the device. They're included in PDFs (turn off with "Include photos") and in backups.
- **Share a PDF**: **📤 Share this week** on the Timesheet, or **📤 Share PDF** in Reports for any period. That can be a week, 2 weeks, a month, a quarter, a year, or a custom range covering whatever weeks you pick. The app builds the PDF (hours, notes, overtime, benefits coverage and photos) and opens your phone's share sheet, so you can send it by text, email, AirDrop and so on. In a browser that can't share files, it downloads the PDF instead.
- **Backup / restore** to a JSON file, photos included. Your data lives only on this device, so download a backup now and then.

## New in 2.0

- **Google Drive sync**: sign in with Google and your punches, settings, PTO, mileage, holidays and photos are saved to a **Watch Dog** folder in your Drive. The app still works offline and syncs when you're back online. It uses the `drive.file` permission, so it can only see files it created. Sign in on a second phone and everything comes across.
- **Undo**: for 30 minutes after a clock in, clock out, break, edit or delete, the entry shows an **Undo** button. Deleted entries show crossed out with **Undo delete**.
- **Forgot to clock out?** warning after 12 hours on the clock (change or turn off in Settings).
- **Mileage & expenses**: tap **+** on a day → Mileage or Expense. Attach a receipt photo. The mileage rate is in Settings (default $0.70/mi). Totals show on the Timesheet, in Reports, in PDFs and in CSVs.
- **Holidays** (unpaid): tap **+** on a day → Holiday, or add all US holidays for the year at once.
- **Weekly summary**: at the start of each week, the Clock screen shows last week's hours, overtime/PTO, benefits and pay, with a button to share the PDF.
- **Stats** tab: year-to-date totals and a chart of hours per week.
- **Logo** in the header, on PDFs and as the app icon. **About** section in Settings with the version and a "Check for updates" button.

## One-time Google setup (for Drive sync)

Google requires every app that signs in with Google to have its own "client ID". It's free and takes about 10 minutes:

1. Go to **console.cloud.google.com** and sign in with the Google account you'll use. Create a project named "Watch Dog".
2. **APIs & Services → Library**: search for **Google Drive API** and click **Enable**.
3. **APIs & Services → OAuth consent screen** (or "Google Auth Platform → Branding"): choose **External**, set app name "Watch Dog", and add your email as support and developer contact. Under **Audience**, add your own Gmail address as a **Test user**. Under **Data access**, add the scope `.../auth/drive.file`.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**: type **Web application**.
   - Authorized JavaScript origins: `https://badappsstudio.github.io`
   - Authorized redirect URIs: `https://badappsstudio.github.io/watchdog/`
5. Copy the **Client ID** (it ends in `.apps.googleusercontent.com`) into `js/config.js` as `googleClientId`. The client ID is not a secret.

While the app is in "Testing" mode, only the test users you add can sign in. That's fine for personal use. Each Google sign-in lasts about an hour. After that the app keeps working and saving on the phone, and the cloud icon in the header turns amber; tap it to sign in again and sync.

## Install it on your phone

The app has to be opened once from a web address (`https://…`). After that it works fully offline.

1. **Host it (free) with GitHub Pages.** Merge this code into `main`. In the repository go to **Settings → Pages → Build and deployment → Source: GitHub Actions**. The included workflow publishes it to `https://<your-user>.github.io/<repo>/`. GitHub Pages on a private repository needs a paid GitHub plan. You can also upload the folder to Netlify or Cloudflare Pages, or to any static host.
2. **iPhone (Safari):** open the address, tap **Share → Add to Home Screen**.
3. **Android (Chrome):** open the address, tap **Install app** (or ⋮ → **Install app**).

## Voice input and offline use

Voice buttons use the browser's built-in speech recognition:
- **iPhone/iPad (Safari):** recognition usually runs on the device.
- **Chrome on Android/desktop:** recognition usually goes through Google's servers, so the 🎤 buttons need a connection. Offline, use the **microphone key on your phone's keyboard** to dictate into any box instead. The forgiving parser understands the dictated text the same way.
- **Firefox:** no speech recognition, so the 🎤 buttons are hidden. Keyboard dictation still works.

Everything else (clocking, editing, reports, PDFs) works fully offline.

## Files

- `index.html`, `css/app.css`: the UI
- `js/app.js`: app logic, storage, reports, PDF and CSV export, voice
- `js/parse.js`: forgiving date, time and duration parser
- `sw.js`, `manifest.webmanifest`, `icons/`: offline and install support
- `vendor/`: jsPDF and jsPDF-AutoTable (MIT), included so PDFs work offline

To update the app after changing files, bump `VERSION` in `sw.js` so installed copies pick up the change.
