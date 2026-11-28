"use client";

import { useCallback, useRef, useState } from "react";
import { canRecord, useRecorder } from "@/lib/health/useRecorder";

/**
 * The one way food goes in (healthspec.md §5.6): a box to type in, a mic to
 * hold and a camera, along the bottom edge where a thumb reaches. On Home it
 * is a doorway (`onOpen`): touching the box opens the log sheet, which has
 * the same bar with a real input in it.
 */
export function ComposerBar({
  placeholder,
  value = "",
  onChange,
  onSubmit,
  onOpen,
  onAudio,
  onPhoto,
  busy,
  autoFocus,
  voice = true,
  photoLabel = "Photograph a label",
}: {
  placeholder: string;
  value?: string;
  onChange?: (v: string) => void;
  onSubmit?: () => void;
  /** Given on Home, where the box is a button that opens the sheet. */
  onOpen?: () => void;
  onAudio: (audio: Blob) => void;
  onPhoto: (photo: File) => void;
  busy?: boolean;
  autoFocus?: boolean;
  /** Off on a past day: a spoken log is about now. */
  voice?: boolean;
  photoLabel?: string;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const [hint, setHint] = useState<string | null>(null);
  const recorder = useRecorder(
    useCallback(
      (audio: Blob | null) => {
        if (audio) onAudio(audio);
        else setHint("Hold the mic while you talk.");
      },
      [onAudio],
    ),
  );
  const listening = recorder.state !== "idle";
  const typed = value.trim().length > 0;
  const round = "flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink disabled:text-ink-faint";
  const note = listening ? "Listening… let go to send" : (recorder.error ?? hint);

  return (
    <form
      className="flex h-[3.75rem] items-center gap-1 rounded-2xl border border-hairline-strong bg-ground-raised pr-1.5 pl-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (typed && !busy) onSubmit?.();
      }}
    >
      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const photo = e.target.files?.[0];
          e.target.value = "";
          if (photo) onPhoto(photo);
        }}
      />
      {onOpen || note ? (
        <button type="button" onClick={() => (note ? setHint(null) : onOpen?.())} className="h-11 min-w-0 flex-1 truncate text-left text-[1.1rem] text-ink-dim">
          {note ?? placeholder}
        </button>
      ) : (
        <input
          autoFocus={autoFocus}
          aria-label={placeholder}
          value={value}
          onChange={(e) => onChange?.(e.target.value)}
          placeholder={placeholder}
          enterKeyHint="send"
          className="h-11 min-w-0 flex-1 bg-transparent text-[1.1rem] text-ink placeholder:text-ink-dim focus:outline-none"
        />
      )}
      {typed ? (
        <button type="submit" aria-label="Send" disabled={busy} className={`${round} bg-ink !text-ground`}>
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M12 19V5M6 11l6-6 6 6" />
          </svg>
        </button>
      ) : (
        <>
          {voice ? (
            <button
              type="button"
              aria-label="Hold to say it"
              disabled={busy}
              onPointerDown={(e) => {
                e.preventDefault();
                setHint(null);
                if (canRecord()) void recorder.start();
                else setHint("The mic isn't available here. Type it instead.");
              }}
              onPointerUp={() => listening && recorder.stop()}
              onPointerLeave={() => listening && recorder.stop()}
              onContextMenu={(e) => e.preventDefault()}
              className={`${round} touch-none select-none`}
              style={{ background: listening ? "var(--hairline-strong)" : "transparent", WebkitUserSelect: "none", WebkitTouchCallout: "none" }}
            >
              <svg viewBox="0 0 24 24" className="h-[22px] w-[22px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
                <rect x="9" y="3" width="6" height="11" rx="3" />
                <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
              </svg>
            </button>
          ) : null}
          <button type="button" aria-label={photoLabel} disabled={busy} onClick={() => camera.current?.click()} className={round}>
            <svg viewBox="0 0 24 24" className="h-[22px] w-[22px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M4 8h3l1.5-2h7L17 8h3v11H4z" />
              <circle cx="12" cy="13" r="3.5" />
            </svg>
          </button>
        </>
      )}
    </form>
  );
}
