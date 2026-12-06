import { Link } from "react-router";
import { PublicShell } from "@/components/PublicShell";
import { ContactLine } from "@/components/LegalLayout";
import { Button } from "@/components/ui/button";
import { LEGAL_PRODUCT } from "@/lib/legal";

export default function PublicAbout() {
  return (
    <PublicShell
      helpfulPage="about"
      kicker="About"
      title={`About ${LEGAL_PRODUCT}`}
      intro="What this platform is, who it is for, and what its information does and does not mean."
    >
      <div className="space-y-10">
        <section aria-labelledby="about-what" className="space-y-3">
          <h2 id="about-what" className="display text-xl">What it is</h2>
          <p className="text-sm leading-relaxed text-foreground/90">
            {LEGAL_PRODUCT} helps mining operators and authorized oversight staff register sites,
            carry out inspections, record incidents and environmental observations, and follow
            corrective actions through to verification. It also gives the public a channel to raise a
            mining concern and follow what happens to it.
          </p>
        </section>

        <section aria-labelledby="about-who" className="space-y-3">
          <h2 id="about-who" className="display text-xl">Who it is for</h2>
          <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-foreground/90 marker:text-muted-foreground">
            <li><strong>Communities and the public</strong> can report a concern and read approved safety information without an account.</li>
            <li><strong>Workers</strong> can raise safety and labour concerns through Worker Voice, to their company or confidentially to the Ministry.</li>
            <li><strong>Company teams</strong> manage their own sites, findings and corrective actions.</li>
            <li><strong>Authorized Ministry staff</strong> review reports, inspections and risk indicators.</li>
          </ul>
        </section>

        <section aria-labelledby="about-meaning" className="paper space-y-3 p-5">
          <h2 id="about-meaning" className="display text-xl">What its information means</h2>
          <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-foreground/90 marker:text-muted-foreground">
            <li>This is <strong>not an official Government of Liberia system</strong>. It is designed for potential government adoption.</li>
            <li>A community report is a concern for a person to review. It is never a verdict about a company or site.</li>
            <li>Risk scores are explainable indicators, not official determinations.</li>
            <li>AI assistance, where shown, is labelled “AI assistance — not an official determination”.</li>
            <li>Unverified information is shown differently from verified information.</li>
            <li>Public safety content is published only after Ministry review and is general guidance, not legal or medical advice.</li>
          </ul>
        </section>

        <section aria-labelledby="about-contact" className="space-y-3">
          <h2 id="about-contact" className="display text-xl">Questions and feedback</h2>
          <p className="text-sm leading-relaxed text-foreground/90">
            For questions about the platform, <ContactLine />. See the{" "}
            <Link to="/terms" className="underline underline-offset-4">Terms of Use</Link> and{" "}
            <Link to="/privacy" className="underline underline-offset-4">Privacy Policy</Link> for how
            your information is handled.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline"><Link to="/public/help">Visit Help</Link></Button>
          </div>
        </section>
      </div>
    </PublicShell>
  );
}
