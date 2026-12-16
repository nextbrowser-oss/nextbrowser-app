import { createRoot } from "react-dom/client";
import { TooltipProvider } from "../../shared/ui";
import "../../palette.css";
import { MacSetup } from "./MacSetup";
import "./setup.css";

createRoot(document.getElementById("root")!).render(<TooltipProvider><MacSetup /></TooltipProvider>);
