"use client";

import { useEffect, useRef, useState } from "react";

/** Made by scripts/make-demo.ts. */
const CLIPS = [
  { name: "raw", label: "Raw", length: "14.9 s" },
  { name: "edited", label: "Edited", length: "10.6 s" },
] as const;
const button = "rounded-full border border-edge bg-surface px-4 py-2 text-sm font-medium hover:bg-raised";

/** The same recording before and after, side by side. */
export function Demo() {
  const pair = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [sound, setSound] = useState(false);
  const videos = () => Array.from(pair.current?.querySelectorAll("video") ?? []);

  const play = () => {
    // A browser may refuse. Then the still pictures stay.
    void Promise.all(videos().map((video) => video.play())).then(() => setPlaying(true), () => setPlaying(false));
  };
  useEffect(() => {
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) play();
  }, []);

  const toggle = () => {
    if (!playing) return play();
    videos().forEach((video) => video.pause());
    setPlaying(false);
  };
  const toggleSound = () => {
    const edited = videos()[1];
    if (edited) {
      edited.muted = sound;
      if (!sound) {
        edited.currentTime = 0;
        play();
      }
    }
    setSound(!sound);
  };

  return (
    <div className="flex flex-col items-center gap-5">
      <div ref={pair} className="flex w-full max-w-xl items-center justify-center">
        {CLIPS.map(({ name, label, length }) => (
          <figure
            key={name}
            className={`relative overflow-hidden rounded-3xl ${name === "raw" ? "-mr-6 w-[44%] opacity-90" : "z-1 w-[54%] shadow-2xl ring-4 ring-accent"}`}
          >
            <video
              muted
              loop
              playsInline
              preload="metadata"
              aria-label={`${label} demo clip`}
              poster={`/demo/${name}.jpg`}
              src={`/demo/${name}.mp4`}
              className="block aspect-9/16 w-full bg-raised object-cover"
            />
            <figcaption
              className={`absolute bottom-3 left-3 rounded-full px-3 py-1 text-xs font-semibold tabular-nums ${name === "raw" ? "bg-ink text-page" : "bg-accent text-on-accent"}`}
            >
              {label} · {length}
            </figcaption>
          </figure>
        ))}
      </div>
      <div className="flex gap-3">
        <button type="button" className={button} onClick={toggle}>{playing ? "Pause" : "Play"}</button>
        <button type="button" className={button} onClick={toggleSound}>{sound ? "Mute" : "Play with sound"}</button>
      </div>
      <p className="max-w-md text-center text-xs text-muted">
        A demo with a drawn speaker and a computer voice. Its edit was planned by hand and rendered by ReelChemy.
      </p>
    </div>
  );
}
