import type { Metadata } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import "./globals.css";

export const metadata: Metadata = {
  title: "Recruiting Swarm",
  description: "Agentic hiring pipeline: resume → fit score → outreach → booked interview.",
};

const bypass = process.env.NEXT_PUBLIC_E2E_BYPASS === "1" || !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const body = (
    <html lang="en">
      <body className="min-h-screen font-sans">{children}</body>
    </html>
  );
  return bypass ? body : <ClerkProvider>{body}</ClerkProvider>;
}
