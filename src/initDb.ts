import type { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";

import { ALERGENOS, IDENTIDADES, MATRICULAS_SEMILLA } from "./datos-semilla";
import { ESTADO_APROBADA, ESTADOS } from "./estados";
import { cargarPesos, leerJson } from "./libro";
import { prisma } from "./prisma";

type FilaJson = {
  nombre: string;
  dosisKg?: string;
  indicar?: string;
  preparar?: string;
  administrar?: string;
  alerta?: string;
  detalle?: string[];
  cantidadMin: number;
  cantidadMax: number;
  unidad: string;
};

type LibroJson = {
  categorias: { clave: string; nombre: string; nota?: string }[];
  correcciones: { peso: number; seccion: string; item: string; libro: string; motivo: string }[];
  tablas: { peso: number; secciones: Record<string, FilaJson[]> }[];
};

const HOSPITAL_DE_PRUEBA = "Hospital de Niños";

function sinRepetir(nombres: string[]): string[] {
  return [...new Set(nombres)];
}

function enTandas<T>(datos: T[], tamano: number): T[][] {
  return Array.from({ length: Math.ceil(datos.length / tamano) }, (_, i) => datos.slice(i * tamano, (i + 1) * tamano));
}

function idDe(ids: Map<string, number>, nombre: string): number {
  const id = ids.get(nombre);
  if (id === undefined) throw new Error(`Falta ${nombre} en el catálogo`);
  return id;
}

async function sembrarEstados(): Promise<void> {
  for (const nombre of ESTADOS) {
    await prisma.estadoCuenta.upsert({ where: { nombre }, update: {}, create: { nombre } });
  }
}

async function sembrarCatalogosDelLibro(libro: LibroJson) {
  const identidades = Object.values(IDENTIDADES).flat();

  const unidades = sinRepetir(libro.tablas.flatMap((tabla) => Object.values(tabla.secciones).flatMap((filas) => filas.map((fila) => fila.unidad))));
  for (const nombre of unidades) {
    await prisma.unidad.upsert({ where: { nombre }, update: {}, create: { nombre } });
  }

  for (const nombre of sinRepetir(identidades.map((identidad) => identidad.via))) {
    await prisma.via.upsert({ where: { nombre }, update: {}, create: { nombre } });
  }

  const nombresViaCima = sinRepetir(identidades.flatMap((identidad) => (identidad.viaCima ? [identidad.viaCima] : [])));
  for (const nombre of nombresViaCima) {
    await prisma.viaCima.upsert({ where: { nombre }, update: {}, create: { nombre } });
  }

  const principios = sinRepetir([
    ...identidades.flatMap((identidad) => (identidad.principioActivo ? [identidad.principioActivo] : [])),
    ...ALERGENOS.map((alergeno) => alergeno.principioActivo),
  ]);
  for (const nombre of principios) {
    await prisma.principioActivo.upsert({ where: { nombre }, update: {}, create: { nombre } });
  }

  const principiosPorNombre = new Map((await prisma.principioActivo.findMany()).map((p) => [p.nombre, p.id]));
  for (const alergeno of ALERGENOS) {
    const principioActivoId = idDe(principiosPorNombre, alergeno.principioActivo);
    await prisma.alergeno.upsert({
      where: { nombre: alergeno.nombre },
      update: { principioActivoId },
      create: { nombre: alergeno.nombre, principioActivoId },
    });
  }

  return {
    unidades: new Map((await prisma.unidad.findMany()).map((u) => [u.nombre, u.id])),
    vias: new Map((await prisma.via.findMany()).map((v) => [v.nombre, v.id])),
    viasCima: new Map((await prisma.viaCima.findMany()).map((v) => [v.nombre, v.id])),
    principios: principiosPorNombre,
  };
}

type TextosDeFila = {
  dosisKg?: string;
  indicar?: string;
  preparar?: string;
  administrar?: string;
  alerta?: string;
  detalle: string[];
  correccion?: { textoLibro: string; motivo: string };
};

async function sembrarLibro(): Promise<void> {
  const libro = leerJson<LibroJson>("libro.json");
  const catalogos = await sembrarCatalogosDelLibro(libro);
  const idsActivos: number[] = [];
  const porNombre = new Map<string, number>();

  for (const [ordenCategoria, categoria] of libro.categorias.entries()) {
    const guardada = await prisma.categoria.upsert({
      where: { clave: categoria.clave },
      update: { nombre: categoria.nombre, orden: ordenCategoria },
      create: { clave: categoria.clave, nombre: categoria.nombre, orden: ordenCategoria },
    });

    if (categoria.nota) {
      await prisma.categoriaNota.upsert({
        where: { categoriaId: guardada.id },
        update: { texto: categoria.nota },
        create: { categoriaId: guardada.id, texto: categoria.nota },
      });
    } else {
      await prisma.categoriaNota.deleteMany({ where: { categoriaId: guardada.id } });
    }

    for (const [orden, identidad] of (IDENTIDADES[categoria.clave] ?? []).entries()) {
      const datos = {
        viaId: idDe(catalogos.vias, identidad.via),
        esCritico: identidad.esCritico ?? false,
        activo: true,
        orden,
      };
      const medicamento = await prisma.medicamento.upsert({
        where: { categoriaId_nombre: { categoriaId: guardada.id, nombre: identidad.nombre } },
        update: datos,
        create: { ...datos, nombre: identidad.nombre, categoriaId: guardada.id },
      });

      if (identidad.principioActivo) {
        const principioActivoId = idDe(catalogos.principios, identidad.principioActivo);
        await prisma.medicamentoPrincipioActivo.upsert({
          where: { medicamentoId: medicamento.id },
          update: { principioActivoId },
          create: { medicamentoId: medicamento.id, principioActivoId },
        });
      } else {
        await prisma.medicamentoPrincipioActivo.deleteMany({ where: { medicamentoId: medicamento.id } });
      }

      if (identidad.viaCima) {
        const viaCimaId = idDe(catalogos.viasCima, identidad.viaCima);
        await prisma.medicamentoViaCima.upsert({
          where: { medicamentoId: medicamento.id },
          update: { viaCimaId },
          create: { medicamentoId: medicamento.id, viaCimaId },
        });
      } else {
        await prisma.medicamentoViaCima.deleteMany({ where: { medicamentoId: medicamento.id } });
      }

      idsActivos.push(medicamento.id);
      porNombre.set(`${categoria.clave}/${identidad.nombre}`, medicamento.id);
    }
  }

  await prisma.medicamento.updateMany({ where: { id: { notIn: idsActivos } }, data: { activo: false } });

  const filas: Prisma.FilaLibroCreateManyInput[] = [];
  const textos = new Map<string, TextosDeFila>();
  for (const tabla of libro.tablas) {
    for (const [seccion, items] of Object.entries(tabla.secciones)) {
      for (const item of items) {
        const medicamentoId = porNombre.get(`${seccion}/${item.nombre}`);
        if (medicamentoId === undefined) throw new Error(`Falta la identidad de ${seccion}/${item.nombre}`);
        const correccion = libro.correcciones.find(
          (otra) => otra.peso === tabla.peso && otra.seccion === seccion && otra.item === item.nombre
        );
        filas.push({
          medicamentoId,
          peso: tabla.peso,
          cantidadMin: item.cantidadMin,
          cantidadMax: item.cantidadMax,
          unidadId: idDe(catalogos.unidades, item.unidad),
        });
        textos.set(`${medicamentoId}/${tabla.peso}`, {
          dosisKg: item.dosisKg,
          indicar: item.indicar,
          preparar: item.preparar,
          administrar: item.administrar,
          alerta: item.alerta,
          detalle: item.detalle ?? [],
          correccion: correccion ? { textoLibro: correccion.libro, motivo: correccion.motivo } : undefined,
        });
      }
    }
  }

  await prisma.$transaction([
    prisma.filaLibro.deleteMany(),
    ...enTandas(filas, 400).map((data) => prisma.filaLibro.createMany({ data })),
  ]);

  const dosisKg: Prisma.FilaDosisKgCreateManyInput[] = [];
  const indicar: Prisma.FilaIndicarCreateManyInput[] = [];
  const preparar: Prisma.FilaPrepararCreateManyInput[] = [];
  const administrar: Prisma.FilaAdministrarCreateManyInput[] = [];
  const alerta: Prisma.FilaAlertaCreateManyInput[] = [];
  const correccion: Prisma.FilaCorreccionCreateManyInput[] = [];
  const detalle: Prisma.FilaDetalleCreateManyInput[] = [];

  const guardadas = await prisma.filaLibro.findMany({ select: { id: true, medicamentoId: true, peso: true } });
  for (const guardada of guardadas) {
    const propios = textos.get(`${guardada.medicamentoId}/${guardada.peso}`);
    if (!propios) continue;
    const filaId = guardada.id;
    if (propios.dosisKg) dosisKg.push({ filaId, texto: propios.dosisKg });
    if (propios.indicar) indicar.push({ filaId, texto: propios.indicar });
    if (propios.preparar) preparar.push({ filaId, texto: propios.preparar });
    if (propios.administrar) administrar.push({ filaId, texto: propios.administrar });
    if (propios.alerta) alerta.push({ filaId, texto: propios.alerta });
    if (propios.correccion) correccion.push({ filaId, ...propios.correccion });
    for (const [orden, linea] of propios.detalle.entries()) detalle.push({ filaId, orden, texto: linea });
  }

  await prisma.$transaction([
    ...enTandas(dosisKg, 800).map((data) => prisma.filaDosisKg.createMany({ data })),
    ...enTandas(indicar, 800).map((data) => prisma.filaIndicar.createMany({ data })),
    ...enTandas(preparar, 800).map((data) => prisma.filaPreparar.createMany({ data })),
    ...enTandas(administrar, 800).map((data) => prisma.filaAdministrar.createMany({ data })),
    ...enTandas(alerta, 800).map((data) => prisma.filaAlerta.createMany({ data })),
    ...enTandas(correccion, 800).map((data) => prisma.filaCorreccion.createMany({ data })),
    ...enTandas(detalle, 800).map((data) => prisma.filaDetalle.createMany({ data })),
  ]);
  await cargarPesos();
}

async function sembrarMatriculas(): Promise<void> {
  for (const registro of MATRICULAS_SEMILLA) {
    const especialidad = await prisma.especialidad.upsert({
      where: { nombre: registro.especialidad },
      update: {},
      create: { nombre: registro.especialidad },
    });
    await prisma.matricula.upsert({
      where: { numero: registro.matricula },
      update: {},
      create: { numero: registro.matricula, nombre: registro.nombre, dni: registro.dni, especialidadId: especialidad.id },
    });
  }
}

async function sembrarUsuarios(): Promise<void> {
  if (await prisma.usuario.findUnique({ where: { email: "admin@kidose.com" } })) return;

  await prisma.usuario.create({
    data: {
      nombre: "Admin Kidose",
      email: "admin@kidose.com",
      contrasena: await bcrypt.hash("Admin123", 10),
      dni: "10000000",
      administrador: { create: {} },
    },
  });

  const hospital = await prisma.hospital.upsert({
    where: { nombre: HOSPITAL_DE_PRUEBA },
    update: {},
    create: { nombre: HOSPITAL_DE_PRUEBA },
  });

  async function crearMedico(nombre: string, email: string, dni: string, matricula: string) {
    return prisma.usuario.create({
      data: {
        nombre,
        email,
        contrasena: await bcrypt.hash("Medico123", 10),
        dni,
        medico: {
          create: {
            matricula: { connect: { numero: matricula } },
            hospital: { connect: { id: hospital.id } },
            estado: { connect: { nombre: ESTADO_APROBADA } },
          },
        },
      },
    });
  }

  const laura = await crearMedico("Laura Fernández", "medico@kidose.com", "30123456", "123456");
  const martin = await crearMedico("Martín Gómez", "medico2@kidose.com", "28456789", "234567");

  const lucia = await prisma.usuario.create({
    data: {
      nombre: "Lucía Ramos",
      email: "paciente@kidose.com",
      contrasena: await bcrypt.hash("Paciente123", 10),
      dni: "52345678",
      paciente: {
        create: {
          fechaNacimiento: new Date("2023-07-15T12:00:00Z"),
          direccion: "AV SANTA FE 1234, Comuna 1, Ciudad Autónoma de Buenos Aires",
          latitud: -34.5957,
          longitud: -58.3835,
          pesoKg: 14,
          alergias: {
            create: [{ alergeno: { connect: { nombre: "Ketamina" } } }, { alergeno: { connect: { nombre: "Midazolam" } } }],
          },
        },
      },
    },
  });

  async function dosis(nombre: string, hora: string) {
    const medicamento = await prisma.medicamento.findFirstOrThrow({ where: { nombre, activo: true } });
    const fila = await prisma.filaLibro.findFirstOrThrow({ where: { medicamentoId: medicamento.id, peso: 14 } });
    return {
      medicamentoId: medicamento.id,
      cantidad: fila.cantidadMax,
      unidadId: fila.unidadId,
      hora: new Date(hora),
    };
  }

  await prisma.atencion.create({
    data: {
      pacienteId: lucia.id,
      medicoId: martin.id,
      hospitalId: hospital.id,
      pesoKg: 14,
      fecha: new Date("2026-05-03T12:40:00Z"),
      dosis: {
        create: [await dosis("Metilprednisolona", "2026-05-03T12:40:00Z"), await dosis("Sulfato de magnesio (asma)", "2026-05-03T12:55:00Z")],
      },
    },
  });
  await prisma.atencion.create({
    data: {
      pacienteId: lucia.id,
      medicoId: laura.id,
      hospitalId: hospital.id,
      pesoKg: 14,
      fecha: new Date("2026-08-12T00:05:00Z"),
      dosis: {
        create: [await dosis("Midazolam IV / IM", "2026-08-12T00:05:00Z"), await dosis("Levetiracetam", "2026-08-12T00:20:00Z")],
      },
    },
  });
}

export async function initDatabase(): Promise<void> {
  await sembrarEstados();
  await sembrarMatriculas();
  await sembrarLibro();
  await sembrarUsuarios();
}

if (require.main === module) {
  initDatabase()
    .then(() => {
      console.log("Base de datos lista");
      return prisma.$disconnect();
    })
    .catch((error) => {
      console.error("No se pudo preparar la base de datos", error);
      process.exit(1);
    });
}
