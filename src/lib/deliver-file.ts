// Hands a generated file to the browser and always says so on screen. Phones and installed apps do
// not always show a download, so the message also offers the share/save sheet, or another try.
import { toast } from "sonner";

function save(file: File) {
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

const canShare = (file: File) =>
  typeof navigator.canShare === "function" && window.matchMedia?.("(pointer: coarse)").matches && navigator.canShare({ files: [file] });

export function deliverFile(file: File): void {
  save(file);
  const share = canShare(file);
  toast.success(`Downloading ${file.name}`, {
    id: `file:${file.name}`,
    description: "Look in your Downloads folder.",
    action: {
      label: share ? "Share or save" : "Download again",
      // A fresh tap, so the browser treats it as asked for.
      onClick: () => {
        if (!share) return save(file);
        navigator.share({ files: [file] }).catch((e: unknown) => {
          if ((e as Error)?.name !== "AbortError") save(file);
        });
      },
    },
  });
}
