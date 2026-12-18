// ---------------------------------------------------------------------------
// WORKER VOICE — report form. Two doors onto the same form:
//   /operate/voice  signed-in members: named, confidential or anonymous
//   /voice          no account: anonymous only, with the code posted at the site
// The audience comes first (the company's own reviewers, or the Ministry), then the privacy choice,
// in plain words, before anything sensitive is typed. The two audiences are separate channels
// (migrations 0046 and 0050): a Ministry report is never visible to the company. Status is
// honest: "saved on this device" is never presented as "received".
// ---------------------------------------------------------------------------
import { DateTimePicker } from "@/components/ui/date-picker";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Copy, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/EmptyState";
import { PageLoading } from "@/components/PageLoading";
import { PublicHeader } from "@/components/PublicHeader";
import { NotSavedError } from "@/lib/offline-store";
import { MAX_PHOTOS, preparePhoto, type PreparedPhoto } from "@/lib/voice-image";
import { jsaSites, type JsaSite } from "@/lib/jsa";
import {
  formatFollowUpCode, formatSiteCode, MAX_DESCRIPTION, MIN_DESCRIPTION, MINISTRY_CATEGORIES, MINISTRY_EMERGENCY_NOTICE,
  MINISTRY_GROUP_LABEL, MINISTRY_MODE_INFO, MINISTRY_ROUTING_NOTICE, MODE_INFO, newFollowUpCode, normalizeSiteCode,
  ABOUT_MANAGEMENT_NOTICE, memberSiteCode, PERSONAL_INFO_NOTICE, PHOTO_NOTICE, replyMine, RETALIATION_NOTICE, ROUTING_NOTICE, siteInfoByCode, siteIsSmall, SMALL_SITE_NOTICE,
  VOICE_CATEGORIES, VOICE_PREVIOUS, VOICE_URGENCIES,
  type MinistryCategory, type VoiceCategory, type VoiceChannel, type VoiceFields, type VoiceMode, type VoiceUrgency,
} from "@/lib/voice";
import { describeItem, enqueue, flushQueue, listQueue, removeFromQueue } from "@/lib/voice-queue";
import { myVoiceReports, type MyReport } from "@/lib/voice-review";
import { myMinistryReports } from "@/lib/ministry-voice-review";
import type { QueuedReport } from "@/lib/voice";

type Phase = "form" | "received" | "saved" | "attention" | "not_saved";

const infoFor = (channel: VoiceChannel, mode: VoiceMode) => (channel === "ministry" ? MINISTRY_MODE_INFO : MODE_INFO)[mode];

function ModeCard({ channel, mode, chosen, onChoose }: { channel: VoiceChannel; mode: VoiceMode; chosen: boolean; onChoose: () => void }) {
  const i = infoFor(channel, mode);
  return (
    <label className={`block cursor-pointer space-y-1 border p-3 text-sm ${chosen ? "border-primary bg-primary/5" : "border-border"}`}>
      <span className="flex items-center gap-2">
        <input type="radio" name="wv-mode" checked={chosen} onChange={onChoose} />
        <span className="font-medium">{i.title}</span>
      </span>
      <span className="block text-muted-foreground">{i.summary}</span>
      {chosen && (
        <span className="block space-y-2 pt-1">
          <span className="block">{i.who}</span>
          <span className="block text-xs font-medium uppercase tracking-wide text-muted-foreground">What this does not protect</span>
          <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">{i.limits.map((l, k) => <li key={k}>{l}</li>)}</ul>
        </span>
      )}
    </label>
  );
}

function Receipt({ phase, code, message, channel, onAgain }: { phase: Phase; code: string; message: string | null; channel: VoiceChannel; onAgain: () => void }) {
  const [copied, setCopied] = useState(false);
  const shown = formatFollowUpCode(code, channel);
  const heading = phase === "received" ? "Received by MineGuard" : phase === "saved" ? "Saved on this device. Not yet received." : phase === "attention" ? "Saved on this device. It needs a change." : "Not saved";
  return (
    <section className="space-y-3 border border-border p-4" aria-live="polite">
      <h2 className="text-lg font-semibold">{heading}</h2>
      {phase === "received" && <p className="text-sm">{channel === "ministry" ? "Your report reached MineGuard and is waiting for review by Ministry reviewers. Your company cannot see it." : "Your report reached MineGuard and is waiting for review by your company\u2019s reviewers."}</p>}
      {phase === "saved" && <p className="text-sm">{message ?? "MineGuard has not received it yet."} It will be sent when you are connected. Do not rely on it until this page says Received.</p>}
      {phase === "attention" && <p className="text-sm">{message}</p>}
      {phase === "not_saved" && <p className="text-sm">{message}</p>}
      {phase !== "not_saved" && (
        <div className="space-y-2">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Your follow-up code</p>
          <p className="break-all font-mono text-lg font-semibold" data-testid="follow-up-code">{shown}</p>
          <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard?.writeText(shown).then(() => setCopied(true)); }}><Copy className="size-4" /> {copied ? "Copied" : "Copy code"}</Button>
          <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
            <li>Keep this code somewhere private. It is the only way to check this report&apos;s progress.</li>
            <li>We cannot recover it for you, and we cannot look it up by your name.</li>
            <li>Anyone who has the code can see the report&apos;s progress, so do not share it.</li>
            <li>Check progress at <Link className="underline" to="/voice/status">Check a report</Link>. You will see a stage and the messages between you and the reviewers, and nothing else.</li>
          </ul>
        </div>
      )}
      <Button onClick={onAgain}>Send another report</Button>
    </section>
  );
}

export function VoiceReportForm({ context }: { context: "member" | "public" }) {
  const member = context === "member";
  const [mode, setMode] = useState<VoiceMode | null>(member ? null : "anonymous");
  const [sites, setSites] = useState<JsaSite[] | null>(member ? null : []);
  const [siteId, setSiteId] = useState("");
  const [siteCodeText, setSiteCodeText] = useState("");
  const [channel, setChannel] = useState<VoiceChannel>("company");
  const ministry = channel === "ministry";
  const [category, setCategory] = useState<VoiceCategory | MinistryCategory | "">("");
  const [urgency, setUrgency] = useState<VoiceUrgency | "">("");
  const [description, setDescription] = useState("");
  const [occurred, setOccurred] = useState("");
  const [previous, setPrevious] = useState<"no" | "yes" | "unsure">("no");
  const [about, setAbout] = useState<"none" | "reviewer" | "management">("none");
  const concerns = about === "reviewer";
  const [photos, setPhotos] = useState<PreparedPhoto[]>([]);
  const [photoMsg, setPhotoMsg] = useState<string | null>(null);
  const [small, setSmall] = useState(false);
  const [paused, setPaused] = useState(false);
  const [replyTo, setReplyTo] = useState<{ id: string; channel: VoiceChannel; text: string } | null>(null);
  const [replyMsg, setReplyMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<Phase>("form");
  const [receipt, setReceipt] = useState<{ code: string; message: string | null } | null>(null);
  const [queue, setQueue] = useState<QueuedReport[]>([]);
  const [mine, setMine] = useState<(MyReport & { channel: VoiceChannel })[]>([]);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    void (async () => {
      const [q, s, m, mm] = await Promise.all([
        listQueue(), member ? jsaSites().catch(() => [] as JsaSite[]) : Promise.resolve([] as JsaSite[]),
        member ? myVoiceReports().catch(() => [] as MyReport[]) : Promise.resolve([] as MyReport[]),
        member ? myMinistryReports().catch(() => [] as MyReport[]) : Promise.resolve([] as MyReport[]),
      ]);
      return { q, s, m: [...m.map((x) => ({ ...x, channel: "company" as const })), ...mm.map((x) => ({ ...x, channel: "ministry" as const }))] };
    })().then((r) => { if (live) { setQueue(r.q); setSites(r.s); setMine(r.m); if (r.s.length === 1) setSiteId((x) => x || r.s[0].id); } });
    return () => { live = false; };
  }, [member, tick]);

  // members choosing anonymous: fetch the site's code for them, when online. It is posted at the site too.
  useEffect(() => {
    if (!member || mode !== "anonymous" || !siteId) return;
    let live = true;
    void memberSiteCode(channel, siteId).then((c) => { if (live) setSiteCodeText(c); }, () => undefined);
    return () => { live = false; };
  }, [member, mode, siteId, channel]);

  // before anything is typed: is this a small site, and is anonymous intake paused for it?
  useEffect(() => {
    if (!mode) return;
    let live = true;
    if (member && siteId) void siteIsSmall(siteId).then((v) => { if (live) setSmall(v); });
    if (mode === "anonymous" && normalizeSiteCode(siteCodeText).length === 10) void siteInfoByCode(siteCodeText, channel).then((i) => { if (live) { if (i.valid) setSmall(!!i.smallSite); setPaused(!!i.paused); } });
    return () => { live = false; };
  }, [member, mode, siteId, siteCodeText, channel]);

  const addPhotos = async (files: FileList | null) => {
    if (!files) return;
    setPhotoMsg(null);
    for (const f of Array.from(files)) {
      if (photos.length >= MAX_PHOTOS) { setPhotoMsg(`You can attach up to ${MAX_PHOTOS} photos.`); break; }
      const r = await preparePhoto(f);
      if (!r.ok) { setPhotoMsg(r.reason); continue; }
      setPhotos((p) => (p.length >= MAX_PHOTOS ? p : [...p, r.photo]));
    }
  };
  const dropPhoto = (id: string) => setPhotos((p) => { p.filter((x) => x.id === id).forEach((x) => URL.revokeObjectURL(x.previewUrl)); return p.filter((x) => x.id !== id); });

  const flush = useCallback(async () => { await flushQueue({ signedIn: member }); setTick((t) => t + 1); }, [member]);
  useEffect(() => {
    const on = () => { void flush(); };
    window.addEventListener("online", on);
    return () => window.removeEventListener("online", on);
  }, [flush]);

  const reset = () => { photos.forEach((p) => URL.revokeObjectURL(p.previewUrl)); setPhotos([]); setAbout("none"); setPhase("form"); setReceipt(null); setDescription(""); setOccurred(""); setCategory(""); setUrgency(""); setError(null); setTick((t) => t + 1); };
  const chooseChannel = (c: VoiceChannel) => { setChannel(c); setCategory(""); };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!mode) return setError("Choose how you want to report first.");
    if (!category || !(ministry ? MINISTRY_CATEGORIES : VOICE_CATEGORIES).some((c) => c.value === category)) return setError("Choose a category.");
    if (member && !siteId) return setError("Choose the site.");
    if (mode === "anonymous" && normalizeSiteCode(siteCodeText).length !== 10) return setError("Enter the 10-character site code posted at your site.");
    if (!category) return setError("Choose a category.");
    if (!urgency) return setError("Choose how urgent it is.");
    if (!ministry && about === "management") return setError(ABOUT_MANAGEMENT_NOTICE);
    const text = description.trim();
    if (text.length < MIN_DESCRIPTION) return setError(`Describe the concern in at least ${MIN_DESCRIPTION} characters.`);
    if (text.length > MAX_DESCRIPTION) return setError(`Please keep it under ${MAX_DESCRIPTION} characters.`);
    const fields: VoiceFields = { category, urgency, description: text, occurredAt: occurred ? new Date(occurred).toISOString() : null, previouslyReported: previous, concernsReviewer: ministry ? false : concerns };
    const id = crypto.randomUUID();
    const code = newFollowUpCode();
    setBusy(true);
    try {
      await enqueue({ id, channel, mode, siteId: mode === "anonymous" ? undefined : siteId, siteCode: mode === "anonymous" ? normalizeSiteCode(siteCodeText) : undefined, fields, attachments: photos.map((p) => p.base64), code });
    } catch (e2) {
      setBusy(false);
      setReceipt({ code, message: e2 instanceof NotSavedError ? "This phone could not save the report, and it has NOT been sent. Free some space or try again." : "The report could not be saved and has NOT been sent. Try again." });
      return setPhase("not_saved");
    }
    let results = await flushQueue({ signedIn: member, only: id });
    if (!results.some((r) => r.id === id)) results = await flushQueue({ signedIn: member, only: id });
    const mineResult = results.find((r) => r.id === id);
    const left = (await listQueue()).find((x) => x.id === id);
    setBusy(false);
    setReceipt({ code, message: left ? describeItem(left) : null });
    setPhase(mineResult?.sent ? "received" : left?.state === "needs_attention" ? "attention" : "saved");
    setTick((t) => t + 1);
  };

  const body = (
    <div className="mx-auto max-w-2xl space-y-4 p-4">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold">Worker Voice</h1>
        <p className="text-sm text-muted-foreground">Raise a concern: to your company about an unsafe condition, near miss, equipment hazard or unsafe procedure, or to the Ministry about a company&apos;s labour practices, unsafe work practices or work habits.</p>
      </header>
      {member && sites === null && <PageLoading shape="form" label="the report form" />}
      {phase !== "form" && receipt ? <Receipt phase={phase} code={receipt.code} message={receipt.message} channel={channel} onAgain={reset} /> : (member && sites === null ? null : (
        <form onSubmit={submit} className="space-y-4">
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">1. Who should receive this?</legend>
            <label className={`block cursor-pointer space-y-1 border p-3 text-sm ${!ministry ? "border-primary bg-primary/5" : "border-border"}`}>
              <span className="flex items-center gap-2"><input type="radio" name="wv-channel" checked={!ministry} onChange={() => chooseChannel("company")} /><span className="font-medium">My company</span></span>
              <span className="block text-muted-foreground">A safety concern for your company&apos;s administrators, and the site manager and safety officers assigned to the site, to act on.</span>
            </label>
            <label className={`block cursor-pointer space-y-1 border p-3 text-sm ${ministry ? "border-primary bg-primary/5" : "border-border"}`}>
              <span className="flex items-center gap-2"><input type="radio" name="wv-channel" checked={ministry} onChange={() => chooseChannel("ministry")} /><span className="font-medium">The Ministry</span></span>
              <span className="block text-muted-foreground">Report bad labour practices, unsafe work practices or bad work habits by a company, so government can act. Your company cannot see it.</span>
            </label>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">2. How do you want to report?</legend>
            {(member ? (["named", "confidential", "anonymous"] as VoiceMode[]) : (["anonymous"] as VoiceMode[])).map((m) => (
              <ModeCard key={m} channel={channel} mode={m} chosen={mode === m} onChoose={() => setMode(m)} />
            ))}
            {!member && <p className="text-xs text-muted-foreground">This page needs no account. To send a named or confidential report, <Link className="underline" to="/auth">sign in</Link> and use Worker Voice in your company workspace.</p>}
          </fieldset>

          {mode && (
            <>
              <section className="space-y-2">
                <h2 className="text-sm font-medium">3. Where?</h2>
                {member && (sites ?? []).length === 0 ? (
                  <EmptyState title="No site available to report to" why="You need to be a member of a company site to report from here. Ask your company administrator." />
                ) : member ? (
                  <select aria-label="Site" className="h-9 w-full border border-input bg-background px-2 text-sm" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                    <option value="">Choose the site</option>
                    {(sites ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                ) : null}
                {mode === "anonymous" && (
                  <div className="space-y-1">
                    <Label htmlFor="wv-site-code">Site code</Label>
                    <Input id="wv-site-code" value={formatSiteCode(siteCodeText)} maxLength={11} autoCapitalize="characters" autoComplete="off" onChange={(e) => setSiteCodeText(e.target.value)} placeholder="XXXXX-XXXXX" />
                    <p className="text-xs text-muted-foreground">{member ? "Filled in for you when you are online. It is also posted at your site." : "Posted at your site. It tells MineGuard which site this is for, and nothing about you."}</p>
                  </div>
                )}
              </section>

              <section className="space-y-3">
                <h2 className="text-sm font-medium">4. What is the concern?</h2>
                <div className="space-y-1">
                  <Label htmlFor="wv-cat">Category</Label>
                  <select id="wv-cat" className="h-9 w-full border border-input bg-background px-2 text-sm" value={category} onChange={(e) => setCategory(e.target.value as VoiceCategory)}>
                    <option value="">Choose a category</option>
                    {ministry
                      ? (["labour", "safety", "conduct", "other"] as const).map((g) => (
                          <optgroup key={g} label={MINISTRY_GROUP_LABEL[g]}>
                            {MINISTRY_CATEGORIES.filter((c) => c.group === g).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                          </optgroup>
                        ))
                      : VOICE_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="wv-urg">How urgent?</Label>
                  <select id="wv-urg" className="h-9 w-full border border-input bg-background px-2 text-sm" value={urgency} onChange={(e) => setUrgency(e.target.value as VoiceUrgency)}>
                    <option value="">Choose urgency</option>
                    {VOICE_URGENCIES.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
                  </select>
                  {urgency === "critical" && <p className="text-xs">{ministry ? MINISTRY_EMERGENCY_NOTICE : "If someone is in danger right now, follow your site\u2019s emergency procedure first. This form is not an alarm."}</p>}
                </div>
                <div className="space-y-1">
                  <Label htmlFor="wv-desc">What is happening?</Label>
                  <Textarea id="wv-desc" value={description} maxLength={MAX_DESCRIPTION} rows={6} onChange={(e) => setDescription(e.target.value)} aria-describedby="wv-desc-help" />
                  <p id="wv-desc-help" className="text-xs text-muted-foreground">{PERSONAL_INFO_NOTICE} {description.length}/{MAX_DESCRIPTION}</p>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="wv-when">Approximately when? (optional)</Label>
                  <DateTimePicker id="wv-when" value={occurred} onChange={setOccurred} clearable defaultTime="12:00" />
                </div>
                <fieldset className="space-y-1">
                  <legend className="text-sm">Has this been reported before?</legend>
                  {VOICE_PREVIOUS.map((p) => (
                    <label key={p.value} className="flex items-center gap-2 text-sm"><input type="radio" name="wv-prev" checked={previous === p.value} onChange={() => setPrevious(p.value)} /> {p.label}</label>
                  ))}
                </fieldset>
                {!ministry && (
                  <fieldset className="space-y-1">
                    <legend className="text-sm">Is this about the people who would normally review it?</legend>
                    <label className="flex items-start gap-2 text-sm"><input type="radio" name="wv-about" className="mt-1" checked={about === "none"} onChange={() => setAbout("none")} /> No</label>
                    <label className="flex items-start gap-2 text-sm"><input type="radio" name="wv-about" className="mt-1" checked={about === "reviewer"} onChange={() => setAbout("reviewer")} /> <span>Yes, a site manager or safety officer<span className="block text-xs text-muted-foreground">It will go to your company&apos;s administrators only.</span></span></label>
                    <label className="flex items-start gap-2 text-sm"><input type="radio" name="wv-about" className="mt-1" checked={about === "management"} onChange={() => setAbout("management")} /> Yes, a company administrator or the company&apos;s management</label>
                    {about === "management" && (
                      <span role="alert" className="block space-y-2 border border-amber-500/60 bg-amber-500/5 p-3 text-xs">
                        <span className="block">{ABOUT_MANAGEMENT_NOTICE}</span>
                        <Button type="button" size="sm" onClick={() => { chooseChannel("ministry"); setAbout("none"); }}>Send it to the Ministry instead</Button>
                      </span>
                    )}
                  </fieldset>
                )}
              </section>

              {small && <p role="note" className="border border-amber-500/60 bg-amber-500/5 p-3 text-xs">{SMALL_SITE_NOTICE}</p>}
              {paused && mode === "anonymous" && normalizeSiteCode(siteCodeText).length === 10 && <p role="alert" className="border border-destructive/60 p-3 text-sm">Anonymous reporting is paused for this site. You can still send a named or confidential report after signing in, or speak to your safety officer.</p>}

              <section className="space-y-2">
                <h2 className="text-sm font-medium">Photos (optional)</h2>
                <p className="text-xs text-muted-foreground">{PHOTO_NOTICE}</p>
                <Input aria-label="Add photos" type="file" accept="image/*" multiple disabled={photos.length >= MAX_PHOTOS} onChange={(e) => { void addPhotos(e.target.files); e.target.value = ""; }} />
                {photoMsg && <p role="alert" className="text-xs text-destructive">{photoMsg}</p>}
                {photos.length > 0 && (
                  <ul className="flex flex-wrap gap-2">
                    {photos.map((p) => (
                      <li key={p.id} className="space-y-1 text-xs">
                        <img src={p.previewUrl} alt="Photo to attach" className="h-20 w-20 border border-border object-cover" />
                        <span className="block text-muted-foreground">{Math.round(p.bytes / 1024)} KB</span>
                        <Button type="button" size="sm" variant="ghost" onClick={() => dropPhoto(p.id)}>Remove</Button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="space-y-1 border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
                <p className="flex items-center gap-1 font-medium text-foreground"><ShieldCheck className="size-4" /> Before you send</p>
                <p>{ministry ? MINISTRY_ROUTING_NOTICE : ROUTING_NOTICE}</p>
                <p>{RETALIATION_NOTICE}</p>
              </section>

              {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
              <Button type="submit" disabled={busy || (paused && mode === "anonymous") || (!ministry && about === "management")}>{busy ? "Preparing…" : `Send ${infoFor(channel, mode).title.toLowerCase()}`}</Button>
            </>
          )}
        </form>
      ))}

      {queue.length > 0 && (
        <section className="space-y-2 border border-border p-3" aria-label="Reports waiting on this device">
          <h2 className="text-sm font-medium">Waiting on this device</h2>
          <ul className="space-y-2">
            {queue.map((q) => (
              <li key={q.id} className="space-y-1 text-sm">
                <p><span className="font-medium">{infoFor(q.channel ?? "company", q.mode).title}</span> · saved {new Date(q.savedAt).toLocaleString()}</p>
                <p className="text-muted-foreground">{describeItem(q)}</p>
                <div className="flex gap-2">
                  {q.state !== "needs_attention" && <Button size="sm" variant="outline" onClick={() => { void flush(); }}>Try to send now</Button>}
                  <Button size="sm" variant="ghost" onClick={() => { void removeFromQueue(q.id).then(() => setTick((t) => t + 1)); }}>Delete from this device</Button>
                </div>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">Until a report is sent, its text is stored on this phone. Delete it here if you do not want it kept.</p>
        </section>
      )}

      {member && mine.length > 0 && (
        <section className="space-y-2 border border-border p-3" aria-label="Your named and confidential reports">
          <h2 className="text-sm font-medium">Your named and confidential reports</h2>
          <ul className="space-y-2 text-sm">
            {mine.map((r) => (
              <li key={r.id}>
                <span className="font-medium">{r.stage}</span> · {r.channel === "ministry" ? "to the Ministry" : "to your company"} · {r.mode} · received {r.received_on}
                {r.reporter_update && <span className="block text-muted-foreground">Update{r.reporter_update_on ? ` (${r.reporter_update_on})` : ""}: {r.reporter_update}</span>}
                {r.mode === "confidential" && <span className="block text-xs text-muted-foreground">Your identity has been opened {r.identity_opened} time{r.identity_opened === 1 ? "" : "s"}.</span>}
                {r.can_reply && (replyTo?.id === r.id ? (
                  <span className="mt-1 block space-y-1">
                    <Textarea aria-label="Your message to the reviewers" value={replyTo.text} maxLength={1000} onChange={(e) => setReplyTo({ id: r.id, channel: r.channel, text: e.target.value })} />
                    <span className="flex gap-2">
                      <Button size="sm" disabled={!replyTo.text.trim()} onClick={() => { void replyMine(r.id, replyTo.text, r.channel).then(() => { setReplyTo(null); setReplyMsg("Message sent to the reviewers."); }, () => setReplyMsg("The message could not be sent. Nothing was changed.")); }}>Send message</Button>
                      <Button size="sm" variant="ghost" onClick={() => setReplyTo(null)}>Cancel</Button>
                    </span>
                  </span>
                ) : <Button size="sm" variant="outline" className="mt-1" onClick={() => { setReplyMsg(null); setReplyTo({ id: r.id, channel: r.channel, text: "" }); }}>Reply to the reviewers</Button>)}
              </li>
            ))}
          </ul>
          {replyMsg && <p role="status" className="text-xs">{replyMsg}</p>}
          <p className="text-xs text-muted-foreground">Anonymous reports are not listed here, because nothing links them to you. Use your follow-up code.</p>
        </section>
      )}
    </div>
  );

  return member ? body : (<><PublicHeader width="2xl"><Link className="text-sm underline" to="/voice/status">Check a report</Link></PublicHeader>{body}</>);
}

export default function VoiceReport() { return <VoiceReportForm context="member" />; }
