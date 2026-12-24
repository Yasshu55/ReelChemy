import { AbsoluteFill } from "remotion";
import { GRID, PAPER } from "../theme.ts";

/** Warm grid paper, behind every graphic. */
export function Paper() {
  return (
    <AbsoluteFill
      style={{
        backgroundColor: PAPER,
        backgroundImage: `linear-gradient(${GRID} 2px, transparent 2px), linear-gradient(90deg, ${GRID} 2px, transparent 2px)`,
        backgroundSize: "54px 54px",
        backgroundPosition: "center",
      }}
    />
  );
}
