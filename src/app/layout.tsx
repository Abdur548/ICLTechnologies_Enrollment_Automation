import type { ReactNode } from "react";

export const metadata = { title: "ICL Enroll" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
