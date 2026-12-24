import type { CSSProperties } from "react";
import "./confetti.css";

const PIECES = [
  [-150, -46, -180],
  [-112, -98, 200],
  [-76, -66, -115],
  [-46, -118, 140],
  [-14, -82, -205],
  [22, -122, 175],
  [54, -72, -135],
  [82, -108, 240],
  [114, -64, -195],
  [152, -40, 180],
];
const COLOURS = ["#1ed760", "#ffce72", "#c1a2ff", "#71d9ff", "#ff92b1"];

export function Confetti() {
  return (
    <span className="confetti" aria-hidden="true">
      {PIECES.map(([x, y, spin], index) => (
        <i
          key={index}
          style={
            {
              "--x": `${x}px`,
              "--y": `${y}px`,
              "--spin": `${spin}deg`,
              background: COLOURS[index % COLOURS.length],
            } as CSSProperties
          }
        />
      ))}
    </span>
  );
}
