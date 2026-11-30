import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["googleapis", "@sendgrid/mail"],
  // Fixture-mode extraction reads these at runtime; ship them so a keyless preview deploy still works.
  outputFileTracingIncludes: {
    "/**": ["./fixtures/profiles/**"],
  },
};

export default withWorkflow(nextConfig);
