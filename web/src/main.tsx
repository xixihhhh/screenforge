import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/studio.css";
import { App } from "./App.js";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("./sw.js").catch(() => {
      // Graceful degradation in restricted contexts
    });
  });
}
