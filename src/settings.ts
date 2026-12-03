import { PageSize, Paper, PenKind, ShapeKind } from "./model";

export type Tool = PenKind | "eraser" | "lasso" | "shape" | "text" | "space" | "laser" | "hand";

export interface Settings {
  folder: string;
  pageSize: PageSize;
  paper: Paper;
  paperColor: string;
  fingerDraw: "auto" | "always" | "never";
  holdShape: boolean;
  tool: Tool;
  colors: Record<string, string>;
  sizes: Record<string, number>;
  shape: ShapeKind;
  fill: boolean;
  dashed: boolean;
  eraser: "stroke" | "partial";
  eraserSize: number;
  sticky: boolean;
}

export const DEFAULTS: Settings = {
  folder: "Drawings",
  pageSize: "a4",
  paper: "ruled",
  paperColor: "#ffffff",
  fingerDraw: "auto",
  holdShape: true,
  tool: "pen",
  colors: { pen: "#1b1b1f", fountain: "#1d4ed8", pencil: "#4b5563", highlighter: "#facc15", shape: "#1b1b1f", text: "#1b1b1f" },
  sizes: { pen: 4, fountain: 6, pencil: 3, highlighter: 22, shape: 3, text: 20 },
  shape: "rect",
  fill: false,
  dashed: false,
  eraser: "stroke",
  eraserSize: 14,
  sticky: false,
};

export const PALETTE = ["#1b1b1f", "#ffffff", "#6b7280", "#dc2626", "#ea580c", "#facc15", "#16a34a", "#0891b2", "#1d4ed8", "#7c3aed", "#db2777", "#92400e"];
