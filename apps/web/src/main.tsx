import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";
import { startLanguage } from "./logic/language.ts";

// The Electron shell opens the UI with ?shell=desktop. `frame` says where the window's buttons
// are: "right" (default) and "left" make the top bar the title bar; "native" has its own.
const query = new URLSearchParams(location.search);
if (query.get("shell") === "desktop") {
  const frame = query.get("frame");
  const root = document.documentElement;
  root.classList.add("desktop");
  if (frame === "left" || frame === "native") root.classList.add(`frame-${frame}`);
}

startLanguage();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
