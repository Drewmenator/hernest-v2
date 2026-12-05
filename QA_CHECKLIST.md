# HerNest: Device QA Checklist

Run this on a real phone (TestFlight or Xcode Run) before each tester round.
Tick each box when it behaves as described. Note the build shown under
Me → Notifications & account → Account → Support (for example "2.0.0 · a1b2c3d")
at the top of your notes.

**New in build 22:** Share to HerNest from any app, repeating events (and a school run that repeats
every weekday), editing events you added, a "handled today" line on Today with a weekly recap screen,
Today updating live, Cleo knowing where asks and hand-offs stand, one push on Sundays, and setup not
adding a bill you already have.
**New in build 21:** Cleo ends setup by doing one real thing, Cleo shows her steps and keeps today's chat,
starter prompts that fit the moment, Try again after errors, the mic on iPhone, the partner loop and Hand off,
the Fridge Door (snap any family paper), text that follows the phone's text size, a "You" view in Me,
quieter Bills, smarter morning push, evening "Tomorrow, sorted" and the weekly recap.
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

## New in build 22
- [ ] **Share a photo:** in Photos, tap Share, then **HerNest**. HerNest opens and the photo goes into the Fridge Door, where Cleo reads it and offers cards to approve
- [ ] **Share several photos** (3 to 5) at once: each becomes its own capture
- [ ] **Share a PDF** from Mail or Files: Cleo reads the first page (and says so if there are more pages)
- [ ] **Share text or a link** (selected text in Mail or Messages, a Safari page): Cleo opens with it in her message box, not sent yet
- [ ] **Share with HerNest closed** (force-quit it first): it opens and still picks up what you shared
- [ ] If HerNest doesn't open by itself after sharing, the share card says "Sent to HerNest. Open HerNest to file it.", and opening HerNest picks it up
- [ ] A file HerNest can't read (e.g. a .zip) shows "HerNest can't read this one" instead of failing silently
- [ ] **Handled on Today:** after marking a bill paid or finishing a task, Today shows "N things handled today"; tapping it lists them, with a **This week's recap** link
- [ ] **Weekly recap screen:** shows bills paid (with total in your currency), tasks done and events added this week; nothing invented on a quiet week
- [ ] **Today is live:** with two phones in one household, mark a task done or answer an ask on one; the other's Today updates without reopening
- [ ] **Ask pushes go to the right person:** "asked you to..." reaches only the person asked; "said yes" and "can't do" reach only the asker
- [ ] **Ask Cleo about asks:** "Did Sam do the dentist thing?" and "What does Alex need from me?" get accurate answers, including what's done and what's left in a hand-off
- [ ] **Hand off through Cleo:** "Can Sam take Maya to the eye test Wednesday? He'd need her old glasses" makes ONE hand-off card with the extra to-do
- [ ] **Setup bill already there:** in setup, add a bill with the same name as one already in Bills: Cleo says it's already there and offers **Open Bills**, nothing is added twice
- [ ] **Sunday push:** with both "Tomorrow, sorted" and "Weekly recap" on, Sunday brings ONE push (recap plus tomorrow) around 5 to 7pm and no evening push; tapping it opens the recap

## New in build 21
- [ ] **Setup ends with one real thing** (new account): Cleo offers school run / next bill / plan tomorrow and "Maybe later"; the result shows with Undo, then Open HerNest
- [ ] A child's name with "and" in it (e.g. Alexander) stays one name in setup
- [ ] **Cleo's steps:** while she works, short lines show what she's doing, then fold into one line above her reply. No empty bubble ever appears
- [ ] **Starter prompts** match the time of day (morning vs evening) and mention a bill due soon or a birthday if there is one
- [ ] **Try again:** turn on Airplane Mode, ask Cleo something: a friendly line with **Try again** appears; turn it off, tap Try again, the reply comes
- [ ] **Today's chat stays:** leave the Cleo tab and come back, the chat is still there; tomorrow it starts fresh; signing out clears it
- [ ] **Saying Yes to a memory** shows a "Saved: ..." chip that opens What Cleo knows
- [ ] **Mic on iPhone:** tap the mic, iOS asks for microphone and speech permission, your words appear, it sends after a short pause
- [ ] **Fridge Door:** Cleo header → Fridge Door → snap a flyer or slip. Cards to approve appear; a bill opens the Bills form filled in; the item shows "From a photo" and opens the photo
- [ ] **Long-press the app icon:** "Snap a flyer" opens the capture straight away (also from a closed app)
- [ ] **Partner loop** (needs two accounts in one household): ask Cleo to ask your partner something. You see "Asked Sam: ..." with status; they see "Alex asked you" with Done / I'm on it / Can't do it; you get a push when it's done
- [ ] **Hand off:** on an event or task, Hand off bundles related to-dos and a note; the partner takes it all in one tap; both see "1 of 3 done"
- [ ] **Text size:** iPhone Settings → Display & Brightness → Text Size, make it larger, reopen HerNest: text is bigger and nothing is cut off (check Today, Plan, Cleo, Bills, Me)
- [ ] **Me → You** holds About you, Your family, Connections, Notifications & account, What Cleo knows; tapping your avatar on Today goes there
- [ ] **Plan** shows today first; the ring counts today only
- [ ] **Bills:** marking paid shows a green tick and "Paid. One less thing."
- [ ] **Settings → Notifications:** "Tomorrow, sorted" (off) and "Weekly recap" (on) switches save
- [ ] **Morning push** starts with one specific thing ("Sam's dentist at 3pm. Plus 2 more things today.") in your currency

## Navigation & look
- [ ] All 5 tabs load: **Today, Plan, Cleo, Bills, Me**
- [ ] Plan's segments all load: **Calendar, Tasks, School, Meals**
- [ ] Me shows **Wellness**, **Style** and **You**; You opens About you, Your family, Connections, Notifications & account, and What Cleo knows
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
- [ ] **Repeating:** "Swimming every Tuesday at 4" with **HerNest calendar** chosen: ONE event is added and shows on every Tuesday with a small repeat icon. With **Google Calendar** chosen: the card says "Repeats every Tuesday" and Google shows a repeating event. With **iPhone calendar** chosen: it goes on the HerNest calendar and Cleo says so
- [ ] "Skip swimming next Tuesday": the card says **Just this one**; confirming removes only that day. "Cancel all the swimming": the card says every one of them. Undo puts them back

## Cleo: new skills
- [ ] **Flyer photo:** tap the photo button in Cleo, pick a school flyer. Cleo reads the dates and **offers** events as cards to approve (she never adds them on her own from a photo)
- [ ] **Drafts:** "Write a note to the teacher saying Sam will be off Friday". A draft card appears; **Copy** copies it, **Open in Mail** opens Mail with it filled in
- [ ] **Web questions:** "What time does Target close today?" or "Is it going to rain this weekend?": a current, sensible answer
- [ ] **After a web answer**, ask Cleo to add something to the calendar: she shows a card to approve instead of adding it straight away
- [ ] **Meals:** "Plan dinners for this week and make a grocery list": the meal plan shows in Plan → Meals with a grocery list
- [ ] **Bills:** "I paid the electric bill": that bill shows as paid in Bills

## Calendar
- [ ] Add an event by hand: it shows on the right day
- [ ] **Repeats:** Add event has Never / Every weekday / Every week on / Every day and an optional end date. A repeating event shows on each of its days in Week and Month, on Today, and in the morning notification, with a small repeat icon in Plan
- [ ] **Tap an event you added** (or Cleo added) in Plan: it opens to change or remove. A repeating one asks **Just this one** or **All of them** first. "Just this one" changes or removes only that day; **Undo** in the toast puts it back
- [ ] **School run from setup** (new account): it is one event, every weekday, with no end. After uploading a school calendar with a "No school" day (Plan → School), the school run is not shown on that day
- [ ] An account that got the **old school run** (20 separate events) still shows them as before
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
- Sharing a photo **with a caption** keeps the photo only; the caption is dropped
- Calendar events added on **another phone** appear after reopening HerNest (tasks, bills and asks update live)
- Repeating events have no "this and all following" option; a long school break may not be fully skipped
- **Upgrading to Pro** isn't reachable in the app yet, and payments run in Stripe **test mode**
- Google shows the **unverified app** screen, and allows at most 100 users, until Google verification is done
