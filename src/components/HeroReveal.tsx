import { motion, useReducedMotion } from 'framer-motion';
import { useState, type ReactNode } from 'react';

/**
 * Wrap your hero section in this. It waits (slightly zoomed, blurred, nudged up) until
 * `play` becomes true, then settles downward into place as the ASCII dissolves.
 *
 *   const [revealed, setRevealed] = useState(false);
 *   const [loading, setLoading] = useState(true);
 *
 *   <Navbar />                                   // keep fixed/sticky UI OUTSIDE the wrapper
 *   <HeroReveal play={revealed}><Hero /></HeroReveal>
 *   {loading && (
 *     <LoadingScreen
 *       onDissolveStart={() => setRevealed(true)}
 *       onComplete={() => setLoading(false)}
 *     />
 *   )}
 */
export default function HeroReveal({
  play,
  children,
  className,
}: {
  play: boolean;
  children: ReactNode;
  className?: string;
}) {
  const reduce = useReducedMotion();
  // Once the reveal has finished, drop transform/filter entirely: a leftover `filter` on a
  // full-page layer is heavy (video + blur) and can interfere with scrolling/fixed children.
  const [settled, setSettled] = useState(false);
  const ease = [0.22, 1, 0.36, 1] as const;
  return (
    <div className={className} style={{ overflowX: 'clip' }}>
      <motion.div
        initial={false}
        animate={
          play
            ? { scale: 1, opacity: 1, y: 0, filter: settled ? 'none' : 'blur(0px)' }
            : {
                scale: reduce ? 1 : 1.14,
                opacity: 0,
                y: reduce ? 0 : -28,
                filter: reduce ? 'blur(0px)' : 'blur(12px)',
              }
        }
        transition={{
          scale: { duration: reduce ? 0 : 2.6, ease },
          y: { duration: reduce ? 0 : 2.4, ease },
          filter: { duration: reduce ? 0 : 1.9, ease },
          opacity: { duration: reduce ? 0.4 : 1.4, ease: 'easeOut' },
        }}
        onAnimationComplete={() => {
          if (play) setSettled(true);
        }}
        transformTemplate={settled ? () => 'none' : undefined}
        style={{ transformOrigin: '50% 42%', willChange: play ? 'auto' : 'transform, opacity, filter' }}
      >
        {children}
      </motion.div>
    </div>
  );
}