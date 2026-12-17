// Hands a generated file to the person and always responds on screen.
// Phones: the share sheet opens from the tap (save to Files or Drive, open in a sheet app, send).
// An installed Android app can silently hold back a second browser download until the page is
// reloaded, so phones do not depend on downloads. Desktops download as usual.
import { toast } from "sonner";

function download(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoking at once can cancel the download before the browser has read it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The file as the share sheet accepts it: a bare MIME type, with no ";charset=…". */
export const shareable = (file: File): File => new File([file], file.name, { type: file.type.split(";")[0] });

function phoneCanShare(file: File): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.canShare === "function" &&
    window.matchMedia?.("(pointer: coarse)").matches === true &&
    navigator.canShare({ files: [file] })
  );
}

function announce(title: string, file: File, description: string, label: string, onClick: () => void) {
  toast.success(title, { id: `file:${file.name}`, description, descriptionClassName: "!text-muted-foreground", action: { label, onClick } });
}

function downloadWithNotice(file: File) {
  download(file);
  announce(`Downloading ${file.name}`, file, "Look in your Downloads folder.", "Download again", () => download(file));
}

function share(file: File) {
  navigator.share({ files: [file] }).catch((e: unknown) => {
    const name = (e as Error)?.name;
    if (name === "AbortError") return; // the person closed the sheet
    // The tap was too long ago (a large export): a fresh tap on the button opens the sheet.
    if (name === "NotAllowedError" && navigator.userActivation?.isActive === false) {
      announce(`${file.name} is ready`, file, "Tap to save or send it.", "Share or save", () => share(file));
      return;
    }
    downloadWithNotice(file);
  });
}

export function deliverFile(file: File): void {
  const plain = shareable(file);
  if (phoneCanShare(plain)) share(plain);
  else downloadWithNotice(file);
}
