/** The microphone channel as it is lent to a plugin's page: a function that draws the button, so the page needs to know nothing else. */
import React, { lazy, Suspense } from "react";
import type { LiveVoiceProps } from "./LiveVoice";

const LiveVoice = lazy(() => import("./LiveVoice"));
export type LendVoice = (props: Omit<LiveVoiceProps, "onSettings">) => React.ReactNode;
export const voiceFor = (openSettings: () => void): LendVoice => props => <Suspense fallback={null}>
  <LiveVoice {...props} onSettings={() => { void import("../settings/HelperSettings").then(({ showHelper }) => { showHelper("voice"); openSettings(); }); }} /></Suspense>;
