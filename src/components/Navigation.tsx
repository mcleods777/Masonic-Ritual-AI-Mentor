"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const navItems = [
  { href: "/study", label: "Home", mobileLabel: "Home", icon: "M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" },
  { href: "/upload", label: "Upload", mobileLabel: "Upload", icon: "M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" },
  { href: "/practice", label: "Practice", mobileLabel: "Practice", icon: "M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zM17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" },
  { href: "/progress", label: "Progress", mobileLabel: "Stats", icon: "M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" },
];

export default function Navigation() {
  const pathname = usePathname();

  return (
    <nav className="ritual-navigation fixed bottom-0 left-0 right-0 md:top-0 md:bottom-auto bg-zinc-950 border-t md:border-t-0 md:border-b border-zinc-800 z-50">
      <div className="max-w-5xl mx-auto px-4">
        <div className="flex items-center justify-between h-16">
          {/* Logo - hidden on mobile */}
          <Link
            href="/study"
            className="ritual-navigation__logo hidden md:flex items-center gap-2 font-semibold"
          >
            <svg aria-hidden="true" width="32" height="34" viewBox="0 0 38 40" fill="none" stroke="currentColor" strokeWidth="2.3">
              <circle cx="19" cy="6" r="4" />
              <path d="M5 33L18 10M20 10L33 33M2 18L19 36L36 18" />
            </svg>
            Ritual Mentor
          </Link>

          {/* Nav items */}
          <div className="flex items-center gap-1 w-full md:w-auto justify-around md:justify-end">
            {navItems.map((item) => {
              const isActive = pathname === item.href || (pathname === "/practice-preview" && item.href === "/practice");
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={isActive ? "page" : undefined}
                  className={`ritual-navigation__item
                    flex flex-col md:flex-row items-center gap-0.5 md:gap-2 px-1.5 md:px-3 py-2 md:py-3 rounded-lg transition-colors
                    ${
                      isActive
                        ? "ritual-navigation__item--active"
                        : "ritual-navigation__item--inactive"
                    }
                  `}
                >
                  <svg
                    className="w-5 h-5"
                    fill={item.label === "Practice" ? "currentColor" : "none"}
                    viewBox="0 0 24 24"
                    stroke={item.label === "Practice" ? "none" : "currentColor"}
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d={item.icon} />
                  </svg>
                  <span className="text-xs md:text-sm font-medium">
                    <span className="md:hidden">{item.mobileLabel}</span>
                    <span className="hidden md:inline">{item.label}</span>
                  </span>
                </Link>
              );
            })}
          </div>
        </div>
      </div>
    </nav>
  );
}
