# Weekly Wages

A small web app that replaces the weekly wages Excel workbook. Enter each worker's IN and OUT time for every day; the app works out hours, overtime and the week's wages, the same way the workbook does.

It is a plain static site (HTML + JavaScript, no build step), so it deploys on Vercel as is.

**Live site: https://manifold-wages.vercel.app**

## What it does

- All workers listed by Sl no, grouped **By Bank**, **By Cash** and **By Cash (exact)**, with subtotals and a grand total.
- The main list shows one row per worker: name, weekly wages, whether they get extra OT 1.5x (Yes / No), paid by bank or cash, days worked, total hours, OT, wages and the amount payable. Weekly wages, OT and paid-by can be changed right in the list.
- Each worker has an **+ Add duty** button (**Edit duty** once the week has entries). It opens a pop-up for that worker's week where you type IN / OUT for SUN to SAT; hours worked, working hours, overtime and wages are calculated as you type.
- In the pop-up, a **Full day** box and a **Holiday** tick for every day of the week (they apply to all workers that week). Normal days default to 8 hrs, Sunday and holidays to 6 hrs, and both can be changed (per week, or the defaults in Settings).
- The duty pop-up shows day, date, holiday, full day, IN, OUT, break, hours worked, working hours, overtime and total hours, then wages, PF/ESI deduction, advance, adjustment and the amount payable. **Save** keeps the changes; **Cancel** (or Esc) throws away everything changed since the pop-up opened. Prev / Next worker buttons step through workers, and Print gives a one-page sheet.
- Add, edit, deactivate or remove workers (**Workers** button).
- **Monthly PF/ESI**: every worker's days, hours, normal, overtime and gross earnings for a calendar month, with the PF and ESI of worker and employer, what was already cut in the weekly pay, and the balance to cut. Print it or export it to Excel.
- **Import Excel** reads your existing workbook (workers, and every week's IN/OUT times, holidays and deductions).
- **Export Excel (all workers)**: one file for the week on screen with every worker at once: a **Summary** sheet (one row per worker: wages, OT, days, leave, totals, payable), an **All duty** sheet (each worker's day-by-day IN / OUT, hours and OT, one block after another), and **one sheet per worker** laid out like the duty pop-up.
- **Export CSV** of the week on screen, **Print** of the whole week, **Backup / Restore** of all data as a JSON file.

Times can be typed quickly: `7`, `730`, `7:30`, `17.30` (24-hour clock), or with AM/PM: `5:30 pm`, `530p`, `6am`. Enter moves to the next box. **Settings → Time format** switches the boxes between 24-hour (17:30, the default) and 12-hour AM/PM (5:30 PM). In 12-hour mode an OUT typed without am/pm that would fall before a morning IN is read as PM (IN `8`, OUT `5` = 8:00 AM to 5:00 PM). Times are always stored as 24-hour, so switching the format changes nothing in the wages.

## Wage rules (decoded from the workbook)

For each day:

1. **Hours worked** = OUT − IN − break (break is 30 min by default; it can be changed per day in the pop-up). A shift past midnight is handled.
2. **Working hours** = hours worked, up to the full day (8 hrs normally, 6 hrs on Sunday or a holiday).
3. **Overtime** = hours worked beyond the full day.
4. **Leave**: tick Leave on a day in the pop-up when the worker was on leave. That day counts no hours and no wages (its IN/OUT boxes are cleared and locked), and the main list shows the leave days under Days worked.
5. If a day has no IN/OUT (paid holiday, leave, hours given another way), hours can be typed into **Manual Hr / O.T** in the pop-up.

For the week:

- **Total Hr** = sum of working hours; **Total O.T** = sum of overtime.
- **TOTAL** = Total Hr + Total O.T × 1.5 for "Extra OT 1.5" workers, or Total Hr + Total O.T for "No extra OT" workers.
- **Rate per hour** = weekly wages ÷ 48 (6 days × 8 hrs). A worker paid on another basis (for example a 12-hour gang, weekly wages for 72 hrs) has their own "Wages for hrs" and "Full day hrs" in Workers.
- **Total wages** = TOTAL × rate per hour.
- **Total payable** = Total wages − PF/ESI deduction − advance recovered + other adjustment.
- **By Bank**: the exact amount is paid.
- **By Cash**: the amount is rounded **down** to the nearest ₹100 and the rest is carried to next week as **Due** (added to next week's net wages).
- **By Cash (exact)**: paid in cash without rounding.

Past weeks keep the wages and rules they were paid on. Changing a worker's wages or OT type in Workers applies from the week on screen onward.

## Monthly PF and ESI

- A week that falls in two months is split day by day (or, in Settings, counted whole in the month it ends in). Gross = working hours × rate + overtime × 1.5 × rate; advances and adjustments are not part of it.
- **PF** 12% + 12% on wages up to ₹25,000 a month (from 17-Sep-2026; months before October 2026 use ₹15,000). Of the employer's share 8.33% is pension (EPS); EDLI 0.5% and admin 0.5% come on top. Each amount is rounded to the nearest rupee.
- **ESI** 0.75% + 3.25%, each rounded up to the next rupee. No worker share when the average daily wage is ₹176 or less. Workers above ₹21,000 (without overtime) are flagged, not removed.
- **Overtime** is left out of PF wages, except the part above half of the gross, and counted for ESI. Guides differ on ESI since the labour codes, so both are settings.
- PF, ESI and Pension can be unticked for each worker in Workers.
- The rates (December 2026) come from published payroll guides, not from the gazette. Have a consultant confirm them, and change them in Settings when the rules change. A company-wide minimum admin charge is not added.

## Companies and logins

- **Register company** on the login screen makes a new company. Its name is what everyone types to log in, so each name can be used once. The person who registers becomes its admin.
- Everyone logs in with **company name + user ID + password** (capital or small letters and extra spaces in the name do not matter). There is no Google login and no e-mail address. User IDs belong to one company, so two companies can both have a `ravi`.
- Admins open **Users** to add people, change roles, set a new password or remove someone. Removing a user or setting a new password ends their access straight away.
- **User** role: all wages work. **Admin** role: also Users, Restore and "replace all data" on import.
- Several people can work at once; changes appear on the other screens within moments. Each worker's week is saved separately.
- Keep **two admins** per company. If the only admin forgets the password, nobody in the company can reset it.
- Anyone who can open the site can register a new, empty company. They cannot see any other company.

## Set up Firebase (once)

1. At https://console.firebase.google.com choose **Create a project**. Google Analytics is not needed.
2. **Authentication → Get started → Sign-in method → Email/Password → Enable → Save.** Leave Google off. (The app makes hidden internal e-mail names; users never see them.)
3. **Firestore Database → Create database → Production mode.** Location **asia-south1 (Mumbai)** suits India; it cannot be changed later.
4. Publish the security rules: **Firestore Database → Rules**, replace everything with the contents of `firestore.rules`, **Publish**. Do this before entering real data. (Or `npx firebase login`, then `npx firebase deploy --only firestore --project YOUR-PROJECT-ID`, which also sets the index exemption.)
5. **Project settings → General → Your apps → Web (</>)**, register an app, and copy the config values into `public/firebase-config.js`. They are not secret; the rules protect the data.

Whenever `firestore.rules` changes, publish it again: a Vercel deploy does not do that.

## Run it locally

Needs Node.js 20 or newer. The site itself has nothing to install or build; `npm install` is only for the Firebase test tools, which also need Java 21 or newer.

```
npm start     # serves the public folder (npx serve public); open the address it prints
npm test      # wage rules and data sync
npm run test:rules   # security rules, on the local Firestore emulator
npm run emulators    # local Firebase; then open http://localhost:PORT/?emulator=1
```

Any static file server works instead of `npm start`. Opening `index.html` straight from disk won't work, because the app uses JavaScript modules.

## Deploys

The site is the Vercel project **manifold-wages** (team *watchlist*), connected to this GitHub repository:

- Every push to `main` deploys to production at https://manifold-wages.vercel.app automatically.
- Pushes to other branches and pull requests get their own preview URL.
- No install or build command and no environment variables: `vercel.json` tells Vercel to serve the `public` folder as is (Framework Preset *Other*).

To set it up again from scratch: in Vercel, **Add New… → Project**, import this repository, leave Framework Preset on *Other*, and click **Deploy**.

## Where the data lives

In Cloud Firestore, separately for each company:

```
companies/{code}                  name, settings ({code} = login name, e.g. manifold-impex)
companies/{code}/members/{uid}    who has access, and their role
companies/{code}/logins/{userId}  user ID -> internal sign-in name
companies/{code}/workers/{id}     one worker
companies/{code}/weeks/{Sunday}   holidays, full-day hours, every worker's entry
```

`firestore.rules` lets only a company's own members reach it. The top bar shows **Saved online** when everything has reached the server. The app needs internet; changes made while offline are lost if the page is closed before the connection returns (the browser warns first).

**Backup** still downloads everything as a `.json` file. Firestore's free plan has no automatic backups, so take one regularly.

**Moving from the version without logins:** open the site in the same browser as before and register or log in as admin. If the company is still empty, the app offers to move the old data online.

## Importing the old workbook

Click **Import Excel** and pick the wages workbook. The importer reads the sheet whose name contains "Wages":

- each week block ("01-Dec-2025 to 06-Dec-2025"), its SUN…SAT Hr / O.T columns and the IN / OUT / Min Duty / BRAKE blocks on the right;
- workers by name, with Sl no, account number, IFSC, weekly wages, bank or cash, and whether they get extra OT (worked out from each row's TOTAL);
- PF/ESI deduction, advance and adjustment for each week.

Workers are matched by their exact name, so a name written two ways (for example with and without "(VMC)") becomes two workers; merge them by editing in Workers if needed. The Excel library used for import and export (SheetJS) loads from its CDN the first time, so that needs internet.

**Do not commit the workbook or any backup file to this repository**: they contain bank account numbers. `.gitignore` already excludes `*.xlsx`, `*.csv` and backup files.

## Files

```
public/index.html   page
public/style.css    styles (incl. print layout)
public/app.js       screens, storage, import/export
public/calc.js      wage rules (shared with the tests)
public/monthly.js   monthly earnings, PF and ESI rules (shared with the tests)
public/importer.js  reads the old workbook layout
public/login.js     login, register, users and password windows
public/cloud.js     Firebase logins and Firestore saving
public/sync.js      works out what changed and merges other users' changes
public/firebase-config.js   your Firebase project's values
firestore.rules     who may read and write what
test/               node tests (npm test); test/rules: security rules
vercel.json         tells Vercel to serve /public with no build
```
