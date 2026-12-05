# HerNest — Device QA Checklist

Run this on a real phone (TestFlight or Xcode Run) before each tester round.
Tick each box when it behaves as described. Note the build shown under Settings → Support (for example
"v2.0.0 · a1b2c3d") at the top of your notes.

## First run & sign-in
- [ ] Fresh install lands on **sign-in** (not a blank or brown screen)
- [ ] **Continue with Google** completes and lands in the app (native sign-in)
- [ ] New account goes to **guided onboarding** (Cleo chat), not straight to Today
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
- [ ] Different phone sizes: layout holds (safe areas, nothing clipped under the notch or home bar)

## Cleo
- [ ] Cleo replies in the Cleo tab, streaming text
- [ ] Ask "what's on this week?" and Cleo lists the right days and events
- [ ] Ask a money question: Cleo answers **in the selected currency**
- [ ] "Add dentist Thursday at 3 to my calendar": with **HerNest calendar** chosen, it's added straight away with an **Undo** line; Undo removes it
- [ ] Same request with **Google Calendar** chosen: Cleo shows a card to approve first; approving adds it to Google
- [ ] Ask for something clashing with an existing event: Cleo mentions the clash
- [ ] "Find a pizza place near me": Cleo shows real places with map links; picking one can go into an event
- [ ] "Remind me to buy milk": a task appears in Plan → Tasks
- [ ] What Cleo knows: a memory can be seen and removed

## Calendar
- [ ] Add an event by hand: it shows on the right day
- [ ] School calendar upload (Plan → School): a **.csv** with a title and date column shows events in the review step
- [ ] .ics import still works
- [ ] **Connections → Cleo adds events to:** before choosing, it says "Chosen for you"; picking one saves it and shows a confirmation; options that aren't connected are greyed out with the reason

## Bills
- [ ] Log an expense: it appears and its category updates
- [ ] Add a monthly bill: shows "due in N days" with the right next date
- [ ] Mark paid, edit and delete all work
- [ ] Typing in amount fields does **not** zoom the screen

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
- [ ] **Timing:** the real morning briefing arrives between **7 and 10am your time**, once a day, and never overnight. Check over two mornings

## Connections
- [ ] Google Calendar: connect completes, events sync; **Choose calendars** lists yours and shared ones, and unticking one removes its events
- [ ] After reconnecting Google, **Google Calendar** becomes selectable under "Cleo adds events to"
- [ ] Apple Calendar: allowing iPhone calendars shows **Choose calendars**
- [ ] Gmail: **Scan inbox** finds school or appointment mail and suggests events or tasks
- [ ] Apple Health: connect asks for permission; with data, Wellness fills in; with none, the "Check Health sharing" help shows
- [ ] Oura (if you have a ring): connect completes and Wellness fills in
- [ ] Connected rows offer Reconnect and Disconnect; unconnected ones show Connect

## Resilience
- [ ] Turn on Airplane Mode mid-use: no crash; changes sync after reconnecting
- [ ] Leave the app during Google sign-in and come back: it returns cleanly
- [ ] Force-quit and reopen: lands where expected, data intact

## Known limits (don't log as bugs yet)
- Bank accounts (Plaid) show **Coming soon**
- **Upgrade** falls back to a waitlist until Stripe keys are set
- Google sign-in for calendar and Gmail asks again about **once a week** while the Google app is still in Testing mode
- Outlook needs its API credentials set up before it can connect
