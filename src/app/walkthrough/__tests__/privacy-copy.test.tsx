import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import Walkthrough from "../page";

afterEach(cleanup);

describe("walkthrough privacy disclosures", () => {
  it("describes local comparison without promising unavailable AI coaching", () => {
    render(<Walkthrough />);
    expect(screen.queryAllByText(/Claude Haiku/)).toHaveLength(0);
    expect(screen.getByText(/Rehearsal scoring uses on-device text comparison/)).toBeTruthy();
  });

  it("discloses external speech processing and unencrypted history", () => {
    render(<Walkthrough />);
    expect(screen.queryByText(/never leaves your device/i)).toBeNull();
    expect(screen.getByText(/Browser speech recognition may use the browser vendor/)).toBeTruthy();
    expect(screen.getByText(/Active practice history is encrypted; retained legacy history remains unencrypted/)).toBeTruthy();
  });
});
