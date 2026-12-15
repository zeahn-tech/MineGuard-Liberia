import { Link } from "react-router";
import { PublicShell } from "@/components/PublicShell";
import { ContactLine } from "@/components/LegalLayout";
import { Button } from "@/components/ui/button";

type Faq = { id: string; q: string; a: React.ReactNode };

const FAQS: Faq[] = [
  {
    id: "report",
    q: "How do I report a concern?",
    a: (
      <>
        Open <Link to="/report" className="underline underline-offset-4">Report a concern</Link>,
        describe what you saw and where, and submit. You do not need an account. Contact details
        are optional.
      </>
    ),
  },
  {
    id: "track",
    q: "How do I check on my report?",
    a: (
      <>
        After you submit, you get a tracking code. Save it, then enter it on{" "}
        <Link to="/report/track" className="underline underline-offset-4">Track a report</Link>.
        No sign-in is needed. If you lose the code for an anonymous report, it cannot be recovered.
      </>
    ),
  },
  {
    id: "anonymous",
    q: "Can I report without giving my name?",
    a: "Yes. Community reports are anonymous unless you choose to link them to an account.",
  },
  {
    id: "verdict",
    q: "Does a report mean a company did something wrong?",
    a: "No. Every report is reviewed by a person. A report is a concern to look into, not a finding or a verdict.",
  },
  {
    id: "voice",
    q: "What is Worker Voice?",
    a: (
      <>
        A way for workers to raise safety and labour concerns. A report to the Ministry is
        confidential from the company, while a report to the company goes to its own reviewers.
        Start at <Link to="/voice" className="underline underline-offset-4">Worker Voice</Link>.
      </>
    ),
  },
  {
    id: "emergency",
    q: "Is this for emergencies?",
    a: "No. Do not wait for a reply if someone is in immediate danger. Contact local emergency services and your site’s emergency procedure first.",
  },
  {
    id: "offline",
    q: "What if I have no signal?",
    a: "Field submissions are kept on your device and sent when you are back online. Keep the app open on the same device until it has synced.",
  },
  {
    id: "account",
    q: "I need an account or my access is not working.",
    a: (
      <>
        Company and staff accounts are issued by invitation. For access problems, <ContactLine />.
      </>
    ),
  },
  {
    id: "terms",
    q: "How is my information used?",
    a: (
      <>
        See the <Link to="/privacy" className="underline underline-offset-4">Privacy Policy</Link>,{" "}
        <Link to="/terms" className="underline underline-offset-4">Terms of Use</Link> and{" "}
        <Link to="/cookies" className="underline underline-offset-4">Cookie Policy</Link>.
      </>
    ),
  },
];

export default function PublicHelp() {
  return (
    <PublicShell
      helpfulPage="help"
      kicker="Help"
      title="Help and frequently asked questions"
      intro="Short answers to common questions. You can read this without an account."
    >
      <div className="space-y-8">
        <div className="space-y-2">
          {FAQS.map((f) => (
            <details key={f.id} className="paper group p-4">
              <summary className="min-h-9 cursor-pointer text-sm font-medium">{f.q}</summary>
              <div className="mt-2 text-sm leading-relaxed text-foreground/90">{f.a}</div>
            </details>
          ))}
        </div>
        <section className="paper space-y-3 p-5">
          <h2 className="display text-xl">Still stuck?</h2>
          <p className="text-sm text-muted-foreground">
            Learn more on the <Link to="/public/about" className="underline underline-offset-4">About page</Link>{" "}
            or <ContactLine />.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button asChild><Link to="/report">Report a concern</Link></Button>
            <Button asChild variant="outline"><Link to="/report/track">Track a report</Link></Button>
            <Button asChild variant="outline"><Link to="/help/report">Report a problem with the app</Link></Button>
          </div>
        </section>
      </div>
    </PublicShell>
  );
}
