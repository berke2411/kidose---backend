import { Router } from "express";

import { autenticar, soloRol } from "../auth";
import {
  calcular,
  incluirFila,
  incluirMedicamento,
  leerJson,
  medicamentoPublico,
  normalizarPeso,
  pesosDelLibro,
  textosDeLaFila,
} from "../libro";
import type { Calculo } from "../libro";
import { prisma } from "../prisma";

export const rutasLibro = Router();

type FichaGeneral = {
  clave: string;
  nombre: string;
  items: {
    nombre: string;
    dosis?: string;
    maximo?: string;
    info?: string;
    pasos?: string[];
    calc?: Calculo[];
  }[];
};

type Generales = {
  avisos: string[];
  edadPeso: { edad: string; etiqueta: string; kg: number; texto: string }[];
  formulas: { nombre: string; texto: string }[];
  fichas: FichaGeneral[];
};

const generales = leerJson<Generales>("generales.json");

// GET /api/libro/pesos
rutasLibro.get("/pesos", (_req, res) => {
  res.json({ pesos: pesosDelLibro(), edadPeso: generales.edadPeso, avisos: generales.avisos });
});

// GET /api/libro/alergenos
rutasLibro.get("/alergenos", async (_req, res) => {
  const alergenos = await prisma.alergeno.findMany({ orderBy: { id: "asc" }, include: { principioActivo: true } });
  res.json({
    alergenos: alergenos.map((alergeno) => ({ nombre: alergeno.nombre, principioActivo: alergeno.principioActivo.nombre })),
  });
});

function pesoDelPedido(valor: unknown): { ingresado: number; peso: number } | string {
  const texto = String(valor ?? "").trim();
  const ingresado = Number(texto.split(",").join("."));
  if (texto === "" || !Number.isFinite(ingresado)) return "Falta el peso";
  const peso = normalizarPeso(ingresado);
  if (peso === null) return `El libro no tiene tablas para menos de ${pesosDelLibro()[0]} kg`;
  return { ingresado, peso };
}

rutasLibro.use(autenticar, soloRol("medico"));

// El libro se pide por partes: primero el índice (nombres de las secciones)
// y después solo la sección que el médico abre, para el peso elegido.

// GET /api/libro/categorias
rutasLibro.get("/categorias", async (_req, res) => {
  const categorias = await prisma.categoria.findMany({
    where: { medicamentos: { some: { activo: true } } },
    orderBy: { orden: "asc" },
  });
  res.json({ categorias: categorias.map((categoria) => ({ clave: categoria.clave, nombre: categoria.nombre })) });
});

// GET /api/libro/categorias/resucitacion?peso=10
rutasLibro.get("/categorias/:clave", async (req, res) => {
  const elegido = pesoDelPedido(req.query.peso);
  if (typeof elegido === "string") {
    res.status(400).json({ error: elegido });
    return;
  }

  const categoria = await prisma.categoria.findUnique({ where: { clave: req.params.clave }, include: { nota: true } });
  if (!categoria) {
    res.status(404).json({ error: "La sección no existe" });
    return;
  }

  const filas = await prisma.filaLibro.findMany({
    where: { peso: elegido.peso, medicamento: { activo: true, categoriaId: categoria.id } },
    include: { ...incluirFila, medicamento: { include: incluirMedicamento } },
    orderBy: { medicamento: { orden: "asc" } },
  });

  const items = filas.map((fila) => {
    const { id: medicamentoId, ...datosMedicamento } = medicamentoPublico(fila.medicamento);
    return {
      medicamentoId,
      ...datosMedicamento,
      ...textosDeLaFila(fila),
      cantidadMin: fila.cantidadMin,
      cantidadMax: fila.cantidadMax,
      unidad: fila.unidad.nombre,
    };
  });

  res.json({
    pesoIngresado: elegido.ingresado,
    peso: elegido.peso,
    clave: categoria.clave,
    nombre: categoria.nombre,
    nota: categoria.nota?.texto ?? null,
    items,
  });
});

// GET /api/libro/fichas
rutasLibro.get("/fichas", (_req, res) => {
  res.json({
    fichas: generales.fichas.map((ficha) => ({ clave: ficha.clave, nombre: ficha.nombre })),
    formulas: generales.formulas,
  });
});

// GET /api/libro/fichas/sedacion?peso=10
rutasLibro.get("/fichas/:clave", (req, res) => {
  const elegido = pesoDelPedido(req.query.peso);
  if (typeof elegido === "string") {
    res.status(400).json({ error: elegido });
    return;
  }

  const ficha = generales.fichas.find((otra) => otra.clave === req.params.clave);
  if (!ficha) {
    res.status(404).json({ error: "La ficha no existe" });
    return;
  }

  res.json({
    peso: elegido.peso,
    clave: ficha.clave,
    nombre: ficha.nombre,
    items: ficha.items.map(({ calc, ...item }) => ({
      ...item,
      calculos: (calc ?? []).map((regla) => calcular(regla, elegido.peso)).filter((resultado) => resultado !== null),
    })),
  });
});
