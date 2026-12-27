import type { Metadata, Viewport } from "next";
import { Archivo, Manrope } from "next/font/google";
import { EffectsManager } from "@/components/EffectsManager";
import { GradientCursor } from "@/components/GradientCursor";
import "./globals.css";
import "./f2.css";
import "./skin.css";
import "./f3.css";
import "./f4.css";
import "./f5.css";
import "./f6.css";
import "./f7.css";

const display = Archivo({
  subsets: ["latin"],
  variable: "--font-archivo",
  display: "swap",
});

const body = Manrope({
  subsets: ["latin"],
  variable: "--font-manrope",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Twiggy Genie — Food ordering that listens",
  description:
    "Tell Twiggy Genie what you feel like eating. It searches real restaurants, respects your diet and allergens, and only places an order after you say yes.",
  applicationName: "Twiggy Genie",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#f3f0e8",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body>
        <div className="bg-mesh" aria-hidden="true" />
        <GradientCursor />
        <EffectsManager />
        <a className="skip-link" href="#main-content">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
