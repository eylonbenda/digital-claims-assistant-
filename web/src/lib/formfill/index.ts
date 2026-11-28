import hachshara from "./templates/hachshara";
import migdal from "./templates/migdal";
import menora from "./templates/menora";
import harel from "./templates/harel";
import aig from "./templates/aig";
import shlomo from "./templates/shlomo";
import libra from "./templates/libra";
import phoenix from "./templates/phoenix";
import ayalon from "./templates/ayalon";
import shomera from "./templates/shomera";
import clal from "./templates/clal";
import kash from "./templates/kash";
import haklai from "./templates/haklai";
import wesure from "./templates/wesure";
import anchor from "./templates/anchor";
import direct from "./templates/direct";

// Registry of insurer templates. Add a new insurer = add one template file here.
export const templates = {
  hachshara,
  migdal,
  menora,
  harel,
  aig,
  shlomo,
  libra,
  phoenix,
  ayalon,
  shomera,
  clal,
  kash,
  haklai,
  wesure,
  anchor,
  direct,
} as const;
export type InsurerKey = keyof typeof templates;

export { fillForm } from "./engine";
export type { ClaimData } from "./types";
