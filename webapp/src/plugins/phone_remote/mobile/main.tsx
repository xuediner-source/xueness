/** The phone remote's page (`mobile.html`, served at `/` on the phone door): a phone-sized client of this desktop. */
import React from "react";
import ReactDOM from "react-dom/client";
import { getLocale, loadEnglish } from "../../../i18n";
import "../../../styles.css";
import "../../../styles/conversation.css";
import "./mobile.css";

async function mount(): Promise<void> {
  if (getLocale() === "en") await loadEnglish();
  const { MobileApp } = await import("./MobileApp");
  const rootElement = document.getElementById("root");
  if (!rootElement) return;
  ReactDOM.createRoot(rootElement).render(<React.StrictMode><MobileApp /></React.StrictMode>);
}

void mount();
