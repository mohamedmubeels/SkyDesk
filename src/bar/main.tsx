import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BarApp } from "./BarApp";

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <BarApp />
    </StrictMode>,
  );
}
