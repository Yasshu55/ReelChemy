import { AbsoluteFill } from "remotion";
import type { Theme } from "../theme.ts";

/** Behind every graphic. */
export function Paper({ theme: { colors: { paper, grid }, background } }: { theme: Theme }) {
  return (
    <AbsoluteFill
      style={{
        backgroundColor: paper,
        ...(background.pattern === "grid"
          ? {
              backgroundImage: `linear-gradient(${grid} 2px, transparent 2px), linear-gradient(90deg, ${grid} 2px, transparent 2px)`,
              backgroundSize: `${background.size}px ${background.size}px`,
              backgroundPosition: "center",
            }
          : {}),
      }}
    />
  );
}
