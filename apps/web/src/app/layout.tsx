import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "ReelChemy",
  description: "Edit vertical talking-head videos by transcript or prompt.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh bg-neutral-950 text-neutral-50 antialiased">
        {children}
      </body>
    </html>
  );
}
