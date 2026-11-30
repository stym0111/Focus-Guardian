import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Star } from 'lucide-react';

interface RatingModalProps {
  isOpen: boolean;
  onRate: (stars: number) => void;
}

export const RatingModal: React.FC<RatingModalProps> = ({ isOpen, onRate }) => {
  const [showStars, setShowStars] = useState(false);
  const [hoveredStar, setHoveredStar] = useState(0);

  useEffect(() => {
    if (isOpen) {
      setShowStars(false);
      setHoveredStar(0);
      const timer = setTimeout(() => {
        setShowStars(true);
      }, 15000);
      return () => clearTimeout(timer);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
          />
          <motion.div 
            initial={{ opacity: 0, scale: 0.95, y: 15 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 15 }}
            className="bg-white dark:bg-zinc-900 w-full max-w-[360px] rounded-3xl shadow-2xl relative overflow-hidden border border-slate-200 dark:border-zinc-800 p-5 flex flex-col gap-3"
          >
            {/* Scrollable body content (clear, consistent font size and subtle thin scrollbar) */}
            <div className="max-h-[250px] overflow-y-auto pr-2 space-y-3 text-slate-700 dark:text-zinc-200 text-sm leading-relaxed custom-thin-scrollbar font-normal">
              <p className="font-semibold text-slate-900 dark:text-white">
                Sorry for interrupting Buddy! (^_^!)
              </p>
              <p>
                Can you take a few seconds to rate the extension?
              </p>
              <p>
                Your rating motivates me to improve the extension, fix bugs, and add new features.
              </p>
              <p>
                It also helps new users understand that this extension is worth installing.
              </p>
              <p>
                Any (negative or positive) feedback is helpful. But 5-star rating is highly appreciated.
              </p>
              <p>
                It signals Chrome Webstore that this extension is useful.
              </p>
            </div>

            {/* Stars Section - injected dynamically after 12s without reserving previous space */}
            <AnimatePresence>
              {showStars && (
                <motion.div 
                  initial={{ opacity: 0, height: 0, marginTop: 0 }}
                  animate={{ opacity: 1, height: 'auto', marginTop: 8 }}
                  exit={{ opacity: 0, height: 0, marginTop: 0 }}
                  className="pt-3 border-t border-slate-100 dark:border-zinc-800/80 flex justify-center items-center overflow-hidden"
                >
                  <div 
                    className="flex items-center gap-2"
                    onMouseLeave={() => setHoveredStar(0)}
                  >
                    {[1, 2, 3, 4, 5].map((starIndex) => {
                      const isFilled = starIndex <= hoveredStar;
                      return (
                        <button
                          key={starIndex}
                          onClick={() => onRate(starIndex)}
                          onMouseEnter={() => setHoveredStar(starIndex)}
                          className="p-1 transition-transform active:scale-90 hover:scale-110 focus:outline-none cursor-pointer"
                          title={`Rate ${starIndex} star${starIndex > 1 ? 's' : ''}`}
                        >
                          <Star 
                            size={30} 
                            className={`transition-colors duration-150 ${
                              isFilled 
                                ? 'text-amber-400 fill-amber-400 drop-shadow-[0_2px_8px_rgba(251,191,36,0.5)]' 
                                : 'text-slate-300 dark:text-zinc-600 fill-none'
                            }`}
                          />
                        </button>
                      );
                    })}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
