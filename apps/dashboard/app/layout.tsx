import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Pawser — persistent cloud browsers for AI agents", template: "%s · Pawser" },
  description: "Every agent gets its own Chrome profile in the cloud that stays logged in, controlled through one MCP endpoint.",
  icons: { icon: "/favicon.svg" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans antialiased">{children}</body>
    </html>
  );
}
