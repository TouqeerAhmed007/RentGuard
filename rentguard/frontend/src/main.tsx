import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
// Fonts are bundled (no internet needed on demo day): Marcellus for display, Instrument Sans for text.
import "@fontsource/marcellus/400.css";
import "@fontsource/instrument-sans/400.css";
import "@fontsource/instrument-sans/500.css";
import "@fontsource/instrument-sans/600.css";
import "@fontsource/instrument-sans/700.css";
import "./theme.css";

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
