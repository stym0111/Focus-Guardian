import React from 'react';
import { cn } from '../../lib/utils';


export const Button = ({ 
  children, 
  onClick, 
  variant = 'primary', 
  size = 'md',
  className,
  disabled,
  title,
  type
}: { 
  children: React.ReactNode; 
  onClick?: () => void | Promise<any>; 
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  disabled?: boolean;
  title?: string;
  type?: 'button' | 'submit' | 'reset';
}) => {
  const variants = {
    primary: "bg-emerald-500 text-white hover:bg-emerald-600 shadow-emerald-200 dark:shadow-none",
    secondary: "bg-slate-200 text-slate-800 hover:bg-slate-300 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700",
    ghost: "bg-transparent text-slate-600 hover:bg-slate-200 dark:text-zinc-400 dark:hover:bg-zinc-800",
    danger: "bg-rose-500 text-white hover:bg-rose-600 shadow-rose-200 dark:shadow-none",
    outline: "bg-transparent border border-slate-300 text-slate-600 hover:bg-white dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
  };

  const sizes = {
    sm: "px-3 py-1.5 text-xs rounded-xl",
    md: "px-5 py-3 text-sm rounded-2xl",
    lg: "px-8 py-4 text-base rounded-3xl"
  };

  return (
    <button 
      type={type}
      title={title}
      onClick={() => onClick?.()}
      disabled={disabled}
      className={cn(
        "flex items-center justify-center font-bold transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed gap-2",
        variants[variant],
        sizes[size],
        className
      )}
    >
      {children}
    </button>
  );
};
