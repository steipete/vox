import type { ReactNode } from "react";
import { motion } from "framer-motion";

interface MacWindowProps {
  children: ReactNode;
  title?: string;
  className?: string;
}

export default function MacWindow({ children, title = "", className = "" }: MacWindowProps) {
  return (
    <div
      className={`rounded-xl overflow-hidden mac-shadow bg-[#12121c] border border-white/[0.08] ${className}`}
    >
      <div className="relative h-9 flex items-center px-4 gap-2 border-b border-white/[0.06] bg-[#0f0f16]">
        <div className="flex gap-2" aria-hidden="true">
          {["bg-[#ff5f57]", "bg-[#febc2e]", "bg-[#28c840]"].map((color) => (
            <motion.span
              key={color}
              className={`w-3 h-3 rounded-full ${color} border border-black/10`}
              whileHover={{ scale: 1.2 }}
              transition={{ duration: 0.2 }}
            />
          ))}
        </div>
        {title && (
          <div className="absolute left-1/2 -translate-x-1/2 text-sm text-[#a1a1b6] font-medium tracking-wide">
            {title}
          </div>
        )}
      </div>
      <div className="relative">{children}</div>
    </div>
  );
}
