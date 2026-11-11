/**
 * Starter training modules, one per event role. Admins install them from Training (manage) with
 * "Add role starter modules"; installing never overwrites a module that already exists, so edits made
 * in the portal are kept. Body format: blank line = new block, "## " = heading, "- " lines = bullet list.
 */
type Q = { q: string; options: string[]; answer: number };
export type StarterModule = { id: string; title: string; sort: number; body: string; quiz: Q[] };

const GATE = `This module is for everyone working the gate: checking people in and out, and keeping the line moving safely.

## Before your shift
- Clock in (on My profile) and open the Gate for your event. The gate only opens for people rostered on that event, during the gate window set for it (by default from 6 hours before the start until the end).
- Read the event's Conditions of Entry (the "Conditions of Entry" link in the event bar at the gate desk) and the R&A situational analysis on the event page. Ask your Shift Supervisor if anything is unclear.
- Know who your Shift Supervisor is, and how to reach SOC (cameras) and the R&A head during the event.

## How people get here
Most people are screened before the day. They fill in the event's pre-check form, which they reach from a link or a QR code we send out early, and they accept the event's Conditions of Entry on the form. Some forms ask only for basic details; others ask for more (licence front and back, a person who can vouch for them, family members). R&A reviews every submission. Each person has a status, which decides entry, and a screening result (Not screened, Cleared or Flagged). When someone is approved they get a 4-character entry code.

This is why the door should be fast: the hard work has already been done. Your job is to confirm the right person is holding the right code, and to apply the event's conditions of entry the same way for everyone.

## Checking someone in
- Ask for their entry code and their physical photo ID.
- Enter the code. Check that the name and photo on the ID match the person in front of you and the name on screen.
- Green (approved): press Check IN, apply the wristband and send them to bag check.
- Amber CONDITIONAL: they may enter only after the additional security questions. Ask them calmly and in private, then admit or call your Shift Supervisor.
- Red FLAGGED or PENDING REVIEW: do not admit. Stay polite, do not explain the reason, and call your Shift Supervisor.
- Red box "Flagged in pre-event screening", or the warning "FLAGGED IN SCREENING: read the notes and tell your supervisor": read the attendee's notes, keep the guest waiting politely, and tell your Shift Supervisor before they go further in.
- Already checked in: someone else may be using their code. Do not admit; call your Shift Supervisor.

## Families and groups
Every person has their own code and their own status. Family members never inherit the main applicant's approval. Children under 18 do not need a licence but still need their own code. One code admits one person.

## People who are not on the list
Do not improvise. Send them to the walk-up point (or show the "On the day" form QR code) so they can submit the form, and tell them R&A will review it. Never admit someone "just this once", and never let them use someone else's code.

## Leaving and coming back
Press Check OUT with their code when they leave. People who leave must be screened again to come back in, under the same conditions of entry.

## Keeping it calm
- Be friendly and consistent. Treat every person the same way and apply the same steps.
- If someone becomes upset, do not argue. Step back, stay polite and call your Shift Supervisor.
- If anyone is in immediate danger, call 000, then your Shift Supervisor.

## Privacy
Never share codes, photos or guest details, never photograph the screen, and never let anyone use your login.`;

const SCREENING = `This module is for the gate team and R&A. It explains how we decide whether someone arriving is in good standing or might be a risk, and what to do about it.

## The rule that comes first
We screen behaviour and verified facts, never who someone is. Appearance, ethnicity, nationality, religion, clothing, accent, disability, age, gender or sexuality are never reasons for suspicion. Treating people differently because of these is wrong, it is unlawful, and it makes us worse at spotting real risks because it pulls attention away from what people actually do.

## Signs of good standing
- They completed the pre-check form and have been approved, and their ID matches the name and photo on file.
- Their details are consistent: what they say at the door matches what they submitted.
- Someone known to us vouched for them, and that person is in good standing.
- They follow the conditions of entry and the instructions of staff.

None of these is a guarantee, and missing one is not a red flag on its own. They are what we expect to see.

## Behaviours that need a closer look
- ID that does not match the person, the code or the form, or a refusal to show ID.
- A story that changes, or answers that contradict the pre-check submission.
- Trying to get in without being checked: tailgating, a group pushing one person through on another's code, or using a side or staff entrance.
- Unusual interest in security: asking about guard numbers, camera positions, shift changes or exits, or filming entrances and staff.
- Carrying items, or behaving in ways, that the event's conditions of entry do not allow.
- Repeatedly walking past or watching the entrance without coming in.
- Hostility or pressure aimed at getting around the process, such as demanding to skip checks or name-dropping to avoid them.

## How to weigh what you see
- Nervousness on its own means very little. Many people are nervous at security.
- Look for a cluster of behaviours, or behaviour that changes when they notice they are being watched.
- Compare with what is normal for this event and this crowd, not with your own assumptions.
- Ask a neutral question ("Can you remind me who you came with today?") and judge the answer, not the person.

## What to do
- Do not accuse, confront or block someone physically.
- Keep the conversation friendly and slow things down: "Just a moment while I check something."
- Tell your Shift Supervisor quietly. They will bring in SOC (cameras) and R&A.
- Write what you saw in the attendee's notes: plain facts, time and place, what was said. No opinions or labels.
- If anyone is in immediate danger, call 000, then your Shift Supervisor.

## Conditional entry
A CONDITIONAL status means R&A wants extra questions asked before entry. Ask them privately and politely, record the answers in the notes, and call your Shift Supervisor if anything does not add up.`;

const RA = `This module is for the Research & Analysis (R&A) team, who review people before the event and keep the team informed during it. The R&A head maintains the event's situational analysis and working lists.

## How submissions reach you
- Admins create form links in Check-in admin > Form Links ("Create a form link"). Purpose is either "Pre-check (before the event)" or "On the day (at the gate)", tied to an event, with Opens and Closes times. Each link card has QR (SVG) and QR (PNG) downloads to send out or print. The earlier pre-check links go out, the more time you have, and the shorter the line at the door.
- "What the form asks for" is Basic (name, email, phone), Full (adds licence, residence, social, community, voucher, notes, family) or Custom (each field Required, Optional or Do not ask). Less-known groups should get the Full form.
- Each link card counts its people, how many are not screened and how many are flagged. "See people" opens that list.
- On the Attendees tab, the Screening column shows Not screened, Cleared or Flagged. Use the "All screening" and "All forms" filters to work through one form's Not screened people at a time.
- Someone we already know gets their normal result from the form (their codes if approved). An unknown person arrives as Pending review and Not screened. If a Cleared person sends new information, they go back to Not screened for you to look at again.

## Reviewing a person
- Confirm identity: the licence photo, name and date of birth match the submission, and the licence front and back are clear and consistent.
- Check the voucher: is the person who vouched known to us and in good standing?
- Check consistency: phone, email, residence and community details make sense together, and match any earlier submissions.
- Use only information that is relevant to safety and fairly available, such as a public social handle the person gave us. Do not dig into private lives.
- Never use protected traits (ethnicity, religion, nationality, gender, sexuality, disability, age) as a reason for a decision.

## Screening result and status
Screening (Not screened, Cleared, Flagged) records your review. Status is what decides entry at the gate. Set both: a Flagged screening result shows the gate a red "Flagged in pre-event screening" box and a warning to read the notes, even if their status lets them in.

- Approved: identity confirmed and nothing of concern. They get their entry code.
- Conditional: admit after extra questions. Write in the notes exactly what the gate should ask.
- Rejected (shows as FLAGGED at the gate): do not admit. The person is asked for more information instead of being told why. Record your reasons in the notes.
- Leave as pending if you are waiting for more information. Pending people cannot get in.
- Review family members one by one. They never inherit the main applicant's approval.

## Good practice
- Decide on evidence, write your reasons down, and be consistent: two people with the same facts should get the same outcome.
- Be proportionate. A missing detail is a reason to ask, not a reason to flag.
- When unsure, ask for more information or escalate to the R&A head.
- Re-check people whose details change after approval.

## On event day
- Before doors open, update the situational analysis on the event page: expected numbers, known concerns, and the conditions of entry. Brief the Shift Supervisor and gate team.
- Keep working lists current, and review walk-up submissions quickly so the door is not held up.
- Work with SOC (cameras) when the gate raises a concern, and record what was decided.

## Privacy
Licence photos and personal details stay inside the portal. Never download, screenshot, forward or discuss them outside the team, and share only what someone needs to do their job.`;

export const STARTER_MODULES: StarterModule[] = [
  {
    id: 'role-gate', title: 'Gate team: running the door', sort: 10, body: GATE,
    quiz: [
      { q: 'A code shows CONDITIONAL. What do you do?', options: ['Refuse entry', 'Ask the additional security questions privately, then admit or call your Shift Supervisor', 'Admit them straight away'], answer: 1 },
      { q: 'The screen says the guest is already checked in. What does that suggest?', options: ['A system glitch, admit them', 'Someone may be using their code, so do not admit and call your Shift Supervisor', 'They can check in twice'], answer: 1 },
      { q: 'An approved guest arrives with a teenage child who has no code. What happens?', options: ['The child comes in on the parent\'s code', 'The child needs their own code; send them to submit the pre-check form', 'Children never need screening'], answer: 1 },
      { q: 'Someone is not on the list but says they are a friend of the organiser. What do you do?', options: ['Let them in this once', 'Send them to the walk-up point or pre-check QR code so R&A can review them', 'Lend them a spare code'], answer: 1 },
      { q: 'A guest left and wants to come back in. What applies?', options: ['They walk straight back in', 'They are screened again under the same conditions of entry', 'They are banned for the day'], answer: 1 },
    ],
  },
  {
    id: 'role-screening', title: 'Screening entrants: good standing and potential threats', sort: 11, body: SCREENING,
    quiz: [
      { q: 'Which of these is a valid reason to look more closely at someone?', options: ['Their religion or ethnicity', 'Their ID does not match the name on their code', 'Their accent', 'What they are wearing'], answer: 1 },
      { q: 'A guest seems nervous but everything else checks out. What does that tell you?', options: ['They are a threat', 'Very little on its own; many people are nervous at security', 'They must be refused'], answer: 1 },
      { q: 'Someone keeps asking how many guards are on and where the cameras are. What do you do?', options: ['Answer their questions', 'Accuse them in front of the line', 'Stay friendly, tell your Shift Supervisor quietly and note the facts'], answer: 2 },
      { q: 'What should go in the attendee notes?', options: ['Your opinion of the person', 'Plain facts: time, place, what was said and done', 'Nothing, notes are optional'], answer: 1 },
    ],
  },
  {
    id: 'role-ra', title: 'R&A team: reviewing people before the event', sort: 12, body: RA,
    quiz: [
      { q: 'A new pre-check submission arrives. What status is it in?', options: ['Approved', 'Pending review', 'Flagged'], answer: 1 },
      { q: 'The main applicant is approved. What about their family members?', options: ['They are approved automatically', 'Each one is reviewed individually', 'They do not need review'], answer: 1 },
      { q: 'A submission is missing one detail but nothing else is concerning. What is proportionate?', options: ['Flag them', 'Ask for more information or leave pending', 'Approve without checking'], answer: 1 },
      { q: 'You set someone to Conditional. What must you also do?', options: ['Nothing else', 'Write in the notes exactly what the gate should ask', 'Email them the questions'], answer: 1 },
      { q: 'Where may licence photos be kept or shared?', options: ['Only inside the portal, with people who need them', 'In the team group chat', 'Screenshots on your phone are fine'], answer: 0 },
    ],
  },
];
