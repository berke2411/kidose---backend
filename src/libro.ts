import fs from "node:fs";
import path from "node:path";

import type { Alergeno, Prisma } from "@prisma/client";

import { prisma } from "./prisma";

export function leerJson<T>(archivo: string): T {
  return JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", archivo), "utf8")) as T;
}

let pesos: number[] = [];

export async function cargarPesos(): Promise<void> {
  const filas = await prisma.filaLibro.findMany({ distinct: ["peso"], select: { peso: true }, orderBy: { peso: "asc" } });
  pesos = filas.map((fila) => fila.peso);
}

export function pesosDelLibro(): number[] {
  return pesos;
}

export function normalizarPeso(peso: number): number | null {
  let elegido: number | null = null;
  for (const candidato of pesos) {
    if (candidato <= peso) elegido = candidato;
  }
  return elegido;
}

export async function alergenosPorNombre(nombres: string[]): Promise<Alergeno[] | null> {
  const todos = await prisma.alergeno.findMany();
  const encontrados: Alergeno[] = [];
  for (const nombre of nombres) {
    const alergeno = todos.find((otro) => otro.nombre.toLowerCase() === nombre.toLowerCase());
    if (!alergeno) return null;
    encontrados.push(alergeno);
  }
  return encontrados;
}

export const incluirMedicamento = {
  via: true,
  principioActivo: { include: { principioActivo: true } },
  viaCima: { include: { viaCima: true } },
} satisfies Prisma.MedicamentoInclude;

export type MedicamentoCompleto = Prisma.MedicamentoGetPayload<{ include: typeof incluirMedicamento }>;

export function medicamentoPublico(medicamento: MedicamentoCompleto) {
  return {
    id: medicamento.id,
    nombre: medicamento.nombre,
    principioActivo: medicamento.principioActivo?.principioActivo.nombre ?? "",
    viaCima: medicamento.viaCima?.viaCima.nombre ?? "",
    via: medicamento.via.nombre,
    esCritico: medicamento.esCritico,
  };
}

export const incluirFila = {
  unidad: true,
  dosisKg: true,
  indicar: true,
  preparar: true,
  administrar: true,
  alerta: true,
  correccion: true,
  detalle: { orderBy: { orden: "asc" } },
} satisfies Prisma.FilaLibroInclude;

export type FilaCompleta = Prisma.FilaLibroGetPayload<{ include: typeof incluirFila }>;

export function textosDeLaFila(fila: FilaCompleta) {
  return {
    dosisKg: fila.dosisKg?.texto ?? "",
    indicar: fila.indicar?.texto ?? "",
    preparar: fila.preparar?.texto ?? "",
    administrar: fila.administrar?.texto ?? "",
    alerta: fila.alerta?.texto ?? "",
    detalle: fila.detalle.map((linea) => linea.texto),
    correccion: fila.correccion ? `El libro imprime «${fila.correccion.textoLibro}» (${fila.correccion.motivo}).` : "",
  };
}

export function resumenDeLaFila(fila: FilaCompleta): string {
  const textos = textosDeLaFila(fila);
  const partes = [
    textos.dosisKg,
    textos.indicar,
    textos.administrar === "" ? "" : `Administrar ${textos.administrar}`,
    textos.preparar,
    ...textos.detalle,
  ];
  return partes.filter((parte) => parte !== "").join(" · ").slice(0, 600);
}

export type Calculo = {
  etiqueta: string;
  porKg?: number[];
  fija?: number[];
  unidad: string;
  por?: string;
  tope?: number;
  pesoDesde?: number;
  pesoHasta?: number;
};

export type ResultadoCalculo = {
  etiqueta: string;
  min: number;
  max: number | null;
  unidad: string;
  por: string | null;
  tope: number | null;
  llegoAlTope: boolean;
};

function redondear(valor: number): number {
  return Math.round(valor * 1000) / 1000;
}

export function calcular(calculo: Calculo, peso: number): ResultadoCalculo | null {
  if (calculo.pesoDesde !== undefined && peso < calculo.pesoDesde) return null;
  if (calculo.pesoHasta !== undefined && peso > calculo.pesoHasta) return null;

  const base = calculo.fija ?? (calculo.porKg ?? []).map((porKg) => porKg * peso);
  if (base.length === 0) return null;

  let llegoAlTope = false;
  const valores = base.map((valor) => {
    if (calculo.tope !== undefined && valor >= calculo.tope) {
      llegoAlTope = true;
      return calculo.tope;
    }
    return redondear(valor);
  });

  return {
    etiqueta: calculo.etiqueta,
    min: valores[0],
    max: valores.length > 1 && valores[1] !== valores[0] ? valores[1] : null,
    unidad: calculo.unidad,
    por: calculo.por ?? null,
    tope: calculo.tope ?? null,
    llegoAlTope,
  };
}
