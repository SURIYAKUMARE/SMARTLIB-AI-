import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors",
  {
    variants: {
      variant: {
        default: "bg-emerald-50 text-[#065F46] border border-emerald-200",
        success: "bg-green-50 text-[#16A34A] border border-green-200",
        warning: "bg-amber-50 text-[#D97706] border border-amber-200",
        error: "bg-red-50 text-[#DC2626] border border-red-200",
        secondary: "bg-slate-100 text-[#64748B] border border-slate-200",
        info: "bg-sky-50 text-sky-700 border border-sky-200",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
