# HerNest: Device QA Checklist

Run this on a real phone (TestFlight or Xcode Run) before each tester round.
Tick each box when it behaves as described. Note the build shown under
Me → Notifications & account → Account → Support (for example "2.0.0 · a1b2c3d")
at the top of your notes.

**New in build 20:** Found in your email (Bills), the privacy summary (Settings), error reports
(Sentry). **New in build 19:** flyer photos, drafts, web questions, meal plans into a grocery
list, moving or cancelling events, asking another adult, overscroll fix.

## First run & sign-in
- [ ] Fresh install lands on **sign-in** (not a blank screen)
- [ ] **Continue with Google** completes and lands in the app
- [ ] **Sign in with Apple** completes and lands in the app
- [ ] New account goes to **guided onboarding** (Cleo chat); her first question appears **once**
- [ ] Onboarding's **add birthdays** step appears after entering kids, and can be skipped
- [ ] Existing account goes straight to **Today**, no re-onboarding
- [ ] Sign out returns to sign-in; signing back in, the data is still there

## Navigation & look
- [ ] All 5 tabs load: **Today, Plan, Cleo, Bills, Me**
- [ ] Plan's segments all load: **Calendar, Tasks, School, Meals**
- [ ] Me shows **Wellness** and **Style**, and its menu opens About you, Your family, Connections, Notifications & account, and What Cleo knows
- [ ] Today's **Full briefing** link opens the briefing; an upcoming trip opens Trips
- [ ] No screen shows a blank or broken card on first run (friendly empty states instead)
- [ ] **Overscroll:** pull down past the top and push up past the bottom of a long screen: no white or pale strip at either edge, in light and dark mode
- [ ] Appearance (Settings): Automatic, Light and Dark all switch cleanly
- [ ] Different phone sizes: layout holds (nothing clipped under the notch or home bar)

## Cleo: everyday
- [ ] Cleo replies in the Cleo tab, streaming text
- [ ] Ask "what's on this week?": Cleo lists the right days and events
- [ ] Ask a money question: Cleo answers **in the selected currency**
- [ ] "Remind me to buy milk": a task appears in Plan → Tasks
- [ ] "Ask my partner to pick up the kids Friday": a task for the other adult appears
- [ ] "Find a pizza place near me": real places with map links; picking one can go into an event
- [ ] What Cleo knows: a memory can be seen and removed

## Cleo: calendar
- [ ] "Add dentist Thursday at 3 to my calendar" with **HerNest calendar** chosen: added straight away with an **Undo** line; Undo removes it
- [ ] Same with **Google Calendar** chosen: Cleo shows a card to approve first; approving adds it to Google
- [ ] "Move the dentist to Friday at 4", then "cancel the dentist": both work, in HerNest and in Google (Google asks first)
- [ ] Ask for something clashing with an existing event: Cleo mentions the clash

## Cleo: new skills
- [ ] **Flyer photo:** tap the photo button in Cleo, pick a school flyer. Cleo reads the dates and **offers** events as cards to approve (she never adds them on her own from a photo)
- [ ] **Drafts:** "Write a note to the teacher saying Sam will be off Friday". A draft card appears; **Copy** copies it, **Open in Mail** opens Mail with it filled in
- [ ] **Web questions:** "What time does Target close today?" or "Is it going to rain this weekend?": a current, sensible answer
- [ ] **After a web answer**, ask Cleo to add something to the calendar: she shows a card to approve instead of adding it straight away
- [ ] **Meals:** "Plan dinners for this week and make a grocery list": the meal plan shows in Plan → Meals with a grocery list
- [ ] **Bills:** "I paid the electric bill": that bill shows as paid in Bills

## Calendar
- [ ] Add an event by hand: it shows on the right day
- [ ] School calendar upload (Plan → School): a **.csv** with a title and date column shows events in the review step
- [ ] .ics import still works
- [ ] **Connections → Cleo adds events to:** picking one saves it and shows a confirmation; options that aren't connected are greyed out with the reason

## Bills
- [ ] Add a monthly bill: shows "due in N days" with the right next date
- [ ] Add a bill from a **photo** of a bill or subscription list, and by **typing it**
- [ ] Mark paid shows an Undo; edit and delete both work
- [ ] An autopay bill on its due date asks "Did autopay go through?"
- [ ] Typing in amount fields does **not** zoom the screen
- [ ] **Found in your email** (needs Gmail connected and a scan, see Connections): receipts show with amount and date
- [ ] **Track as a bill** opens the bill form already filled in (name, amount, monthly on the receipt's day); saving adds the bill and the receipt leaves the list
- [ ] **Not a bill** removes the receipt, and it doesn't come back after the next scan

## Currency (Me → Notifications & account → Account)
- [ ] The currency picker shows; choosing **₦ Naira** updates straight away
- [ ] Bills, Today and Trips all show the new symbol
- [ ] Cleo now talks in the new currency too

## Family & dates
- [ ] A child with a date of birth shows the **correct current age**
- [ ] Editing a family member shows a date-of-birth picker
- [ ] A birthday within a week shows in the briefing

## Notifications
- [ ] Sign-in does **not** ask for notification permission out of the blue
- [ ] Settings → **Turn on notifications** brings up the iOS permission prompt
- [ ] Settings → **Preview morning briefing** sends a push with today's summary
- [ ] Tapping a push opens the matching screen
- [ ] A bill reminder arrives before a bill's due date
- [ ] **Timing:** the real morning briefing arrives between **7 and 10am your time**, once a day, and never overnight. Check over two mornings

## Connections
- [ ] **Google** (Calendar and Gmail): Google shows a "hasn't verified this app" screen. Tap **Advanced**, then **Go to HerNest**; this is expected until Google verifies the app
- [ ] Google Calendar: events sync; **Choose calendars** lists yours and shared ones, and unticking one removes its events
- [ ] After reconnecting Google, **Google Calendar** becomes selectable under "Cleo adds events to"
- [ ] Gmail: **Scan inbox** finds school or appointment mail and suggests events or tasks, and receipts appear in Bills
- [ ] Apple Calendar: allowing iPhone calendars shows **Choose calendars**
- [ ] Outlook Calendar: connect completes and events sync
- [ ] Apple Health: connect asks for permission; with data, Wellness fills in; with none, the "Check Health sharing" help shows
- [ ] Oura (if you have a ring): connect completes and Wellness fills in
- [ ] After connecting, the page that says **Connected** is plum (not brown), and **Done** returns to HerNest
- [ ] Connected rows offer Reconnect and Disconnect; unconnected ones show Connect

## Privacy & account (Me → Notifications & account)
- [ ] **Privacy** shows the short summary; **Privacy policy** and **Terms of service** open gethernest.com in a sheet
- [ ] **Export my data** downloads a file
- [ ] **Send feedback** opens Mail to support@gethernest.com with the build filled in
- [ ] **Delete account** (use a spare account): asks you to type DELETE, removes everything, and returns to sign-in

## Resilience
- [ ] Turn on Airplane Mode mid-use: no crash; changes sync after reconnecting
- [ ] Leave the app during Google sign-in and come back: it returns cleanly
- [ ] Force-quit and reopen: lands where expected, data intact
- [ ] Anything that crashes or shows an error appears in **Sentry → hernest** within a few minutes

## Known limits (don't log as bugs yet)
- Bank accounts (Plaid) show **Coming soon**
- **Upgrading to Pro** isn't reachable in the app yet, and payments run in Stripe **test mode**
- Google shows the **unverified app** screen, and allows at most 100 users, until Google verification is done
