"use client";

import { useEffect } from "react";

export default function PanelClient() {
  useEffect(() => {
    void import("../../../shared/client.js");
  }, []);
  return null;
}
