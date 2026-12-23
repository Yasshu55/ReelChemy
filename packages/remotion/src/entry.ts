// The bundle entry for the export worker. The web app must not import it.
import { registerRoot } from "remotion";
import { Root } from "./Root.tsx";

registerRoot(Root);
