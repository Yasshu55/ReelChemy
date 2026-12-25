import { AbsoluteFill } from "remotion";
import type { Theme } from "../theme.ts";

/** Behind every graphic. A page of footage is a layer of its own. */
export function Paper({ theme: { colors: { paper, grid }, background } }: { theme: Theme }) {
  if (background.pattern === "footage") return null;
  const patterns = {
    plain: {},
    glow: { backgroundImage: `radial-gradient(ellipse 75% 70% at 50% 42%, ${grid} 0%, ${paper} 100%)` },
    grid: {
      backgroundImage: `linear-gradient(${grid} 2px, transparent 2px), linear-gradient(90deg, ${grid} 2px, transparent 2px)`,
      backgroundSize: `${background.size}px ${background.size}px`,
      backgroundPosition: "center",
    },
  };
  return <AbsoluteFill style={{ backgroundColor: paper, ...patterns[background.pattern] }} />;
}
