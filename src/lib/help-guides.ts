// ---------------------------------------------------------------------------
// HELP GUIDES — short, role-based "How do I…?" answers for the Ministry, the company registry and company portals.
// Every guide names a screen by its exact menu label and states only rules the app enforces today
// (checked against the navigation, the role gates and the migrations). Static text: no data, no network.
// If a screen's behaviour changes, change its guide in the same PR (tests/help-guides.test.ts keeps the
// menu labels and routes honest).
// ---------------------------------------------------------------------------
export type HelpAudience = "ministry" | "company" | "registrar";

export interface HelpGuide {
  id: string;
  title: string;
  /** The exact menu label the guide starts from. */
  menu: string;
  /** Router path of that screen. */
  to: string;
  /** Who can do this, when it is not everyone who sees the screen. */
  who?: string;
  steps: string[];
}

export const MINISTRY_GUIDES: HelpGuide[] = [
  {
    id: "oversight",
    title: "See how every company is doing",
    menu: "Company Oversight",
    to: "/portal/oversight",
    steps: [
      "Open Company Oversight to see the companies in one table.",
      "Use Export CSV to take the table away, or Summary report for a printable summary.",
    ],
  },
  {
    id: "licence-expiry",
    title: "Record when a company's licence expires",
    menu: "Licence Expiry",
    to: "/portal/licences",
    who: "Ministry administrators and supervisors (registrars use the same screen in their own workspace)",
    steps: [
      "Open Licence Expiry. Expired and soon-to-expire licences are at the top.",
      "Choose Set date, enter the last valid day, and save. Changing or clearing an existing date needs a reason, which is recorded in the audit log.",
      "The company and the Ministry are warned 30 days before the last valid day. A company needs a licence number on record before a date can be set.",
    ],
  },
  {
    id: "scheduled-exports",
    title: "Get a report by email on a schedule",
    menu: "Scheduled Exports",
    to: "/portal/exports",
    who: "Administrators (company oversight and licence register) and supervisors (licence register). Registrars use the same screen in their own workspace.",
    steps: [
      "Open Scheduled Exports, choose the report, how often, and the weekday or day of the month.",
      "The CSV is emailed at 06:00 Liberia time, only to the address you sign in with. There is no way to send it to anyone else.",
      "Switch a schedule off or delete it at any time. If you lose the right to a report, the schedule switches itself off and says why.",
    ],
  },
  {
    id: "verify-action",
    title: "Verify or close a corrective action",
    menu: "Corrective Actions",
    to: "/portal/corrective-actions",
    who: "Ministry administrators and supervisors",
    steps: [
      "Open Corrective Actions and choose an action the company has submitted.",
      "Read the company's response, then record your decision.",
    ],
  },
  {
    id: "notice",
    title: "Send a notice to companies",
    menu: "Company Notices",
    to: "/portal/notices",
    who: "Ministry administrators",
    steps: [
      "Write the title and message and choose the severity.",
      "Choose whether it goes to every company administrator, or only to companies with a site in the counties you pick. The screen shows how many it will reach.",
      "Send it once. Sending the same notice again does not deliver it twice.",
    ],
  },
  {
    id: "site-requests",
    title: "Answer a company's request for a new site",
    menu: "Site Requests",
    to: "/portal/site-requests",
    who: "Ministry administrators",
    steps: ["Open Site Requests, review the request, and approve or decline it."],
  },
  {
    id: "incidents",
    title: "Read incidents and ask a company to correct something",
    menu: "Incidents",
    to: "/portal/incidents",
    steps: [
      "Incidents are reports owned by the company that filed them. You can read them, and only that company's administrator changes an incident's status.",
      "To ask for a correction, use Company Notices or open a corrective action from an inspection finding.",
    ],
  },
  {
    id: "emergency",
    title: "Follow an emergency alert",
    menu: "Emergency",
    to: "/portal/emergency",
    steps: ["Emergency shows alerts raised by companies for their sites. The Ministry can follow them but cannot raise one."],
  },
  {
    id: "jsa",
    title: "Read a company's Job Safety Analysis",
    menu: "Job Safety Analysis",
    to: "/portal/jsa",
    steps: ["Open Job Safety Analysis to read the analyses your account is allowed to see. The screen shows who reviewed each one."],
  },
  {
    id: "problem",
    title: "Report a problem with the app",
    menu: "Report a problem",
    to: "/help/report",
    steps: ["Describe what happened and what you expected. The developers receive it and you are told when it is answered."],
  },
];

export const COMPANY_GUIDES: HelpGuide[] = [
  {
    id: "respond-action",
    title: "Respond to a corrective action",
    menu: "Corrective Actions",
    to: "/operate/corrective-actions",
    who: "Site managers and safety officers",
    steps: [
      "Open Corrective Actions and choose the action.",
      "Record what you did, then submit it for the Ministry to review.",
    ],
  },
  {
    id: "incident",
    title: "Report an incident",
    menu: "Incidents",
    to: "/operate/incidents",
    steps: [
      "Open Incidents and report what happened, where and when.",
      "Only your company administrator can change an incident's status afterwards.",
    ],
  },
  {
    id: "jsa",
    title: "Prepare a Job Safety Analysis",
    menu: "Job Safety Analysis",
    to: "/operate/jsa",
    steps: [
      "Open Job Safety Analysis, choose the site and list each hazard with its control measure.",
      "Submit it. The screen tells you whether it is approved automatically or waiting for a reviewer.",
    ],
  },
  {
    id: "emergency",
    title: "Raise or follow an emergency alert",
    menu: "Emergency",
    to: "/operate/emergency",
    steps: ["Authorised staff of your company raise alerts for their sites. The Ministry can see them but cannot raise one."],
  },
  {
    id: "site-request",
    title: "Ask for a new site",
    menu: "Site requests",
    to: "/operate/site-requests",
    who: "Company administrators",
    steps: ["Open Site requests, enter the site's details and send the request.", "Its status shows as waiting for the Ministry, approved or declined. Once approved, the site appears in My Sites."],
  },
  {
    id: "licence",
    title: "Check your licence and its expiry date",
    menu: "Company profile",
    to: "/operate/company",
    who: "Company administrators",
    steps: [
      "Company profile shows the licence number and the expiry date the Ministry has on record.",
      "You are warned 30 days before the last valid day, and again after it passes. To renew, contact the Ministry registrar and ask them to record the new date.",
    ],
  },
  {
    id: "team",
    title: "Add people and assign them to sites",
    menu: "Manage Team",
    to: "/operate/team",
    who: "Company administrators",
    steps: ["Open Manage Team to invite people, give them a role and assign them to the sites they work on."],
  },
  {
    id: "voice",
    title: "Let workers speak up",
    menu: "Worker Voice",
    to: "/operate/voice",
    steps: [
      "Workers use Worker Voice to send a report.",
      "People chosen as reviewers handle them in Voice review.",
    ],
  },
  {
    id: "notices",
    title: "Read notices from the Ministry",
    menu: "Ministry notices",
    to: "/operate/notices",
    who: "Company administrators",
    steps: ["Ministry notices lists the notices the Ministry has sent to your company's administrators."],
  },
  {
    id: "security",
    title: "Protect your account",
    menu: "Account Security",
    to: "/operate/security",
    steps: ["Open Account Security to change your password or set up an authenticator app."],
  },
  {
    id: "problem",
    title: "Report a problem with the app",
    menu: "Report a problem",
    to: "/help/report",
    steps: ["Describe what happened and what you expected. The developers receive it and you are told when it is answered."],
  },
];

export const REGISTRAR_GUIDES: HelpGuide[] = [
  {
    id: "register-company",
    title: "Register and approve a company",
    menu: "Companies",
    to: "/registry",
    steps: [
      "Open Companies. Under Register a company, enter the company name and its Ministry licence number.",
      "Choose Register and approve. If the name or licence number looks like one already on file, a warning shows possible duplicates; a true duplicate is refused.",
      "A company that arrived without a licence number is listed under Companies without a licence number. Enter the number there and choose Save.",
    ],
  },
  {
    id: "correct-licence",
    title: "Correct a licence number entered wrongly",
    menu: "Companies",
    to: "/registry",
    steps: [
      "Open Companies, find the company, and choose Correct licence number.",
      "Enter the corrected number and a reason of at least 5 characters, check the old and new numbers shown, then choose Save correction.",
      "A number already used by another company is refused, and a number cannot be removed. The expiry date on record is not changed.",
    ],
  },
  {
    id: "first-administrator",
    title: "Appoint a company's first administrator",
    menu: "Companies",
    to: "/registry",
    steps: [
      "Open Companies and find the company. Under Nominate an administrator, enter their email address and choose Send invitation. The company must be approved.",
      "They receive a one-time email link, sign in with that address and accept. Nothing is granted until they accept, and the invitation expires after 7 days.",
      "Use Resend or Revoke next to a pending invitation. Further staff are managed by the company's own administrator, not by you.",
    ],
  },
  {
    id: "suspend-company",
    title: "Suspend, deactivate or reactivate a company",
    menu: "Companies",
    to: "/registry",
    steps: [
      "Open Companies, find the company, and choose Suspend access or Deactivate.",
      "Write a reason of at least 5 characters. It is recorded in the audit trail. Nothing is deleted.",
      "To restore access, choose Reactivate company (or Approve company for one still in review).",
    ],
  },
  {
    id: "licence-grace",
    title: "Change the licence grace period",
    menu: "Companies",
    to: "/registry",
    steps: [
      "Open Companies and find the Licence grace period card. It shows the current last day and how many companies still have no licence number.",
      "Pick the new last day, write the reason, choose Save grace date, and confirm. Switch off grace period is a separate action that also needs a reason.",
      "After the last day, companies without a licence number cannot request new sites until a number is recorded. Existing sites are not affected.",
    ],
  },
  {
    id: "licence-expiry",
    title: "Record when a company's licence expires",
    menu: "Licence Expiry",
    to: "/registry/licences",
    steps: [
      "Open Licence Expiry. Expired and soon-to-expire licences are at the top.",
      "Choose Set date, enter the last valid day, and save. Changing or clearing an existing date needs a reason, which is recorded in the audit log.",
      "The company and the Ministry are warned 30 days before the last valid day. A company needs a licence number on record before a date can be set.",
    ],
  },
  {
    id: "scheduled-exports",
    title: "Get the licence register by email on a schedule",
    menu: "Scheduled Exports",
    to: "/registry/exports",
    steps: [
      "Open Scheduled Exports, choose the licence expiry register, how often, and the weekday or day of the month.",
      "The CSV is emailed at 06:00 Liberia time, only to the address you sign in with. There is no way to send it to anyone else.",
      "Switch a schedule off or delete it at any time.",
    ],
  },
  {
    id: "security",
    title: "Protect your account",
    menu: "Account Security",
    to: "/registry/security",
    steps: ["Open Account Security to change your password or set up an authenticator app."],
  },
  {
    id: "problem",
    title: "Report a problem with the app",
    menu: "Report a problem",
    to: "/help/report",
    steps: ["Describe what happened and what you expected. The developers receive it and you are told when it is answered."],
  },
];

export const guidesFor = (a: HelpAudience): HelpGuide[] =>
  a === "ministry" ? MINISTRY_GUIDES : a === "registrar" ? REGISTRAR_GUIDES : COMPANY_GUIDES;

/** Case-insensitive match on the title, menu label, who and every step; an empty query keeps everything. */
export function searchGuides(guides: readonly HelpGuide[], query: string): HelpGuide[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...guides];
  return guides.filter((g) => [g.title, g.menu, g.who ?? "", ...g.steps].join(" ").toLowerCase().includes(q));
}
