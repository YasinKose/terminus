import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";
import { IconStyle } from "@/components/IconStyle";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { logCaughtError } from "@/lib/caughtError";
import "@/i18n";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "@/styles/index.css";

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Root element #root not found");
}

createRoot(rootElement, { onCaughtError: logCaughtError }).render(
  <StrictMode>
    <IconStyle>
      <TooltipProvider delayDuration={300}>
        <App />
        <Toaster richColors closeButton />
      </TooltipProvider>
    </IconStyle>
  </StrictMode>,
);
