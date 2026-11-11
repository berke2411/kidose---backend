import bcrypt from "bcryptjs";
import { Router } from "express";

import { autenticar, cargarPerfil, crearToken, incluirPerfil, usuarioPublico } from "../auth";
import { ESTADO_BAJA, ESTADO_PENDIENTE, ESTADO_RECHAZADA } from "../estados";
import { prisma } from "../prisma";
import {
  limpiarAlergias,
  nombresIguales,
  parseFecha,
  texto,
  validarContrasena,
  validarDni,
  validarEmail,
  validarMatricula,
  validarNombre,
  validarPeso,
} from "../validaciones";
import { alergenosPorNombre, normalizarPeso } from "../libro";

export const rutasAuth = Router();

// POST /api/auth/login
rutasAuth.post("/login", async (req, res) => {
  const cuerpo = req.body ?? {};
  const email = texto(cuerpo.email).toLowerCase();
  const contrasena = String(cuerpo.contrasena ?? "");

  if (email === "" || contrasena === "") {
    res.status(400).json({ error: "Faltan el email o la contraseña" });
    return;
  }

  const usuario = await prisma.usuario.findUnique({ where: { email }, include: incluirPerfil });
  const coincide = usuario ? await bcrypt.compare(contrasena, usuario.contrasena) : false;
  if (!usuario || !coincide) {
    res.status(401).json({ error: "Email o contraseña incorrectos" });
    return;
  }

  const estado = usuario.medico?.estado.nombre;
  if (estado === ESTADO_PENDIENTE) {
    res.status(403).json({ error: "Tu cuenta todavía está pendiente de aprobación" });
    return;
  }
  if (estado === ESTADO_RECHAZADA) {
    res.status(403).json({ error: "Tu solicitud de cuenta fue rechazada" });
    return;
  }
  if (estado === ESTADO_BAJA) {
    res.status(403).json({ error: "Tu cuenta fue dada de baja. Comunicate con un administrador" });
    return;
  }

  res.json({ token: crearToken(usuario), usuario: usuarioPublico(usuario) });
});

// GET /api/auth/yo
rutasAuth.get("/yo", autenticar, async (_req, res) => {
  const { id } = res.locals.usuario;
  const usuario = await cargarPerfil(id);
  res.json(usuarioPublico(usuario!));
});

// POST /api/auth/registro
rutasAuth.post("/registro", async (req, res) => {
  const cuerpo = req.body ?? {};
  const rol = texto(cuerpo.rol);
  const nombre = texto(cuerpo.nombre).split(" ").filter((palabra) => palabra !== "").join(" ");
  const dni = texto(cuerpo.dni);
  const email = texto(cuerpo.email).toLowerCase();
  const contrasena = String(cuerpo.contrasena ?? "");

  if (rol !== "medico" && rol !== "paciente") {
    res.status(400).json({ error: "El tipo de cuenta no es válido" });
    return;
  }

  const errorComun =
    validarNombre(nombre) ?? validarDni(dni) ?? validarEmail(email) ?? validarContrasena(contrasena);
  if (errorComun) {
    res.status(400).json({ error: errorComun });
    return;
  }

  if (await prisma.usuario.findUnique({ where: { email } })) {
    res.status(409).json({ error: "Ya existe una cuenta con este email" });
    return;
  }
  if (await prisma.usuario.findUnique({ where: { dni } })) {
    res.status(409).json({ error: "Ya existe una cuenta con este DNI" });
    return;
  }

  const hash = await bcrypt.hash(contrasena, 10);

  if (rol === "medico") {
    const matricula = texto(cuerpo.matricula);
    const hospital = texto(cuerpo.hospital);

    const errorMatricula = validarMatricula(matricula);
    if (errorMatricula) {
      res.status(400).json({ error: errorMatricula });
      return;
    }
    if (hospital === "") {
      res.status(400).json({ error: "Falta el hospital o la institución" });
      return;
    }

    const registrado = await prisma.matricula.findUnique({ where: { numero: matricula }, include: { medico: true } });
    if (!registrado) {
      res.status(400).json({ error: "Esta matrícula no figura en el registro" });
      return;
    }
    if (!nombresIguales(nombre, registrado.nombre)) {
      res.status(400).json({ error: "El nombre no coincide con el de la matrícula" });
      return;
    }
    if (dni !== registrado.dni) {
      res.status(400).json({ error: "El DNI no coincide con el de la matrícula" });
      return;
    }
    if (registrado.medico) {
      res.status(409).json({ error: "Ya existe una cuenta con esta matrícula" });
      return;
    }

    const medico = await prisma.usuario.create({
      data: {
        nombre: registrado.nombre,
        email,
        contrasena: hash,
        dni,
        medico: {
          create: {
            matricula: { connect: { id: registrado.id } },
            hospital: { connectOrCreate: { where: { nombre: hospital }, create: { nombre: hospital } } },
            estado: { connect: { nombre: ESTADO_PENDIENTE } },
          },
        },
      },
      include: incluirPerfil,
    });
    res.status(201).json(usuarioPublico(medico));
    return;
  }

  const fechaNacimiento = parseFecha(cuerpo.fechaNacimiento);
  const hoy = new Date();
  const limiteAntiguo = new Date(hoy.getFullYear() - 120, hoy.getMonth(), hoy.getDate());
  if (!fechaNacimiento || fechaNacimiento > hoy || fechaNacimiento < limiteAntiguo) {
    res.status(400).json({ error: "La fecha de nacimiento no es válida" });
    return;
  }

  const errorPeso = validarPeso(cuerpo.pesoKg);
  if (errorPeso) {
    res.status(400).json({ error: errorPeso });
    return;
  }
  const pesoKg = normalizarPeso(cuerpo.pesoKg);
  if (pesoKg === null) {
    res.status(400).json({ error: "El peso es menor al de las tablas del libro" });
    return;
  }

  const nombresAlergias = limpiarAlergias(cuerpo.alergias ?? []);
  const alergenos = nombresAlergias === null ? null : await alergenosPorNombre(nombresAlergias);
  if (alergenos === null) {
    res.status(400).json({ error: "Las alergias tienen que ser de la lista del libro" });
    return;
  }

  const direccion = texto(cuerpo.direccion);
  if (direccion === "" || typeof cuerpo.latitud !== "number" || typeof cuerpo.longitud !== "number") {
    res.status(400).json({ error: "Falta verificar la dirección" });
    return;
  }

  const paciente = await prisma.usuario.create({
    data: {
      nombre,
      email,
      contrasena: hash,
      dni,
      paciente: {
        create: {
          fechaNacimiento,
          direccion,
          latitud: cuerpo.latitud,
          longitud: cuerpo.longitud,
          pesoKg,
          alergias: { create: alergenos.map((alergeno) => ({ alergeno: { connect: { id: alergeno.id } } })) },
        },
      },
    },
    include: incluirPerfil,
  });
  res.status(201).json(usuarioPublico(paciente));
});
