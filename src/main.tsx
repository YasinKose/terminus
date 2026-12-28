import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";
import { IconStyle } from "@/components/IconStyle";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import "@/i18n";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "@/styles/index.css";

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Root element #root not found");
}

createRoot(rootElement, {
  // Only the Jira view can fail without the rest. React would write down the
  // message as well, and that can hold what somebody wrote in an issue.
  onCaughtError: (error, { componentStack }) => {
    const name = error instanceof Error ? error.name : typeof error;
    console.error(`Jira could not be drawn: ${name}`, componentStack);
  },
}).render(
  <StrictMode>
    <IconStyle>
      <TooltipProvider delayDuration={300}>
        <App />
        <Toaster richColors closeButton />
      </TooltipProvider>
    </IconStyle>
  </StrictMode>,
);
