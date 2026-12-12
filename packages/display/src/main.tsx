import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";

// StrictMode is safe here: useRelayDisplayHost opens the relay connection in an
// effect and stops it on cleanup, so the dev-only double mount leaves one room.
const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
