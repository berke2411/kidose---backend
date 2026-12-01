# Kidose — Backend

API REST de Kidose (app educativa de dosificación pediátrica de emergencia). Express + Prisma + SQLite con TypeScript. Es un proyecto universitario: no maneja datos médicos reales ni implica responsabilidad médica.

El frontend es otro repositorio (`kidose - frontend`). El recorrido de cada pedido es:

```
Expo (pantalla) → fetch() HTTP/JSON → Express (ruta) → Prisma Client → SQLite → respuesta JSON → Expo
```

La app nunca toca la base: solo habla con esta API.

## Versiones

Node 20 o superior · npm 10 · Express 5 · Prisma 6.19 · TypeScript 5.9.3 (fijo, `ts-node` no es compatible con TS 7).

## Instalación y ejecución

```powershell
cd kidose---backend
npm install
copy .env.example .env     # y completar JWT_SECRET con un texto largo
npm run db:init            # crea las tablas y carga los datos iniciales (se puede repetir)
npm run dev                # queda escuchando en http://localhost:3000
```

Después, el frontend: `npx expo start` en la otra carpeta. Primero el backend, después Expo.

Scripts: `dev` (desarrollo con recarga), `build` (compila a `dist/`), `start` (corre `dist/`), `prisma:generate`, `prisma:migrate`, `db:init` (`prisma db push --accept-data-loss` + datos iniciales: si el esquema cambió, la base de desarrollo se reconstruye), `verificar:libro`.

`.env`:

```
DATABASE_URL="file:./dev.db"
JWT_SECRET="un-texto-largo-y-secreto"
PORT=3000
```

El `.env` y la base (`prisma/dev.db`) no se suben a git. Para empezar de cero: borrar `prisma/dev.db` y correr `npm run db:init`. Si la base es de una versión anterior del esquema y `db:init` falla con "Added the required column", correr una vez `npx prisma db push --force-reset` (borra los datos) y después `npm run db:init`.

## Datos iniciales

| Qué | Detalle |
|---|---|
| Cuentas de prueba | `admin@kidose.com` / `Admin123` · `medico@kidose.com` y `medico2@kidose.com` / `Medico123` · `paciente@kidose.com` / `Paciente123` |
| Registro de matrículas | 123456 Laura Fernández (DNI 30123456), 234567 Martín Gómez (28456789), 345678 Sofía Acosta (33987654). La 345678 queda libre para probar el registro de un médico. |
| Libro | Las 38 tablas por peso del libro de Medicamentos en Emergencias Pediátricas (2 a 80 kg), con lo que el libro imprime en cada fila. Ver `data/libro.json` y `src/datos-semilla.ts`. |
| Historial | La paciente de prueba tiene dos atenciones de ejemplo. |

Las tablas se cargan de `data/libro.json` (extraído del PDF del libro) cada vez que arranca la API; `src/datos-semilla.ts` solo agrega lo que el libro no dice (principio activo y vía en CIMA, qué se resalta en rojo). Los pesos son los de las tablas: cualquier peso (del registro, de una atención o de una consulta) se pasa al de la tabla que no lo supera (11,7 kg se usa como 11 kg). Los errores de imprenta del libro están corregidos en `libro.json` y listados en `correcciones` (cada fila corregida lo avisa en la app). Lo que el libro trae fuera de las tablas (algoritmos, sedación, analgesia, etc.) está en `data/generales.json`, con las dosis por kg y sus topes para que la API las calcule. `npm run verificar:libro` revisa que cada dosis sea la dosis por kg por el peso y que cada volumen coincida con la concentración que indica el libro.

## Autenticación

`POST /api/auth/login` devuelve un token (JWT, 7 días). Todas las demás rutas, salvo `health`, `login`, `registro` y `matriculas`, exigen el encabezado `Authorization: Bearer <token>`. Las contraseñas se guardan con hash (bcrypt) y nunca se devuelven. Hay tres roles: `medico`, `paciente` y `admin`; cada ruta indica quién puede usarla (403 si el rol no corresponde).

Una cuenta de médico nueva queda en estado `pendiente` y no puede ingresar hasta que un admin la apruebe.

## Endpoints

Errores: siempre `{ "error": "mensaje" }`. Códigos: 200 lectura/actualización · 201 alta · 400 datos inválidos · 401 sin sesión · 403 sin permiso · 404 no existe · 409 ya existe · 410 código vencido · 500 error del servidor.

| Método | Ruta | Quién | Qué hace |
|---|---|---|---|
| GET | `/api/health` | todos | Confirma que el servidor está encendido → `{ ok: true }` |
| POST | `/api/auth/login` | todos | Body `{ email, contrasena }` → `{ token, usuario }`. 401 si son incorrectos, 403 si la cuenta está pendiente, rechazada o dada de baja |
| GET | `/api/auth/yo` | con sesión | Devuelve el usuario del token |
| POST | `/api/auth/registro` | todos | Crea una cuenta. 201. Médico: `rol, nombre, dni, email, contrasena, matricula, hospital` (la matrícula debe existir y coincidir con nombre y DNI; queda pendiente). Paciente: `rol, nombre, dni, email, contrasena, fechaNacimiento, pesoKg, alergias[], direccion, latitud, longitud` |
| GET | `/api/matriculas/:matricula` | todos | Consulta el registro de matrículas (404 si no figura) |
| GET | `/api/usuarios?estado=pendiente` | admin | Lista cuentas de médicos |
| PATCH | `/api/usuarios/:id` | admin | Body `{ estado: "aprobada" \| "rechazada" \| "baja" }`. Pasos permitidos: pendiente→aprobada/rechazada, aprobada→baja, baja→aprobada (409 en otro caso). Nunca se borra la cuenta |
| GET | `/api/pacientes/:id` | médico, o el propio paciente | Datos del paciente con sus alergias |
| PATCH | `/api/pacientes/:id` | médico, o el propio paciente | Cambia solo lo enviado: `pesoKg` (ambos) y `alergias` (solo el paciente) |
| POST | `/api/qr` | paciente | Genera el código de su QR (vence a los 5 min) → `{ codigo, venceEn }`. 201 |
| POST | `/api/qr/leer` | médico | Body `{ codigo }` → el paciente. 404 si no existe, 410 si venció |
| GET | `/api/libro/alergenos` | pública | Lista de sustancias del libro: las únicas alergias que se pueden cargar |
| GET | `/api/libro/pesos` | pública | Pesos de las tablas del libro, edad y peso aproximado, y avisos del libro |
| GET | `/api/libro/categorias` | médico | Índice de las secciones de la tabla por peso (solo clave y nombre) |
| GET | `/api/libro/categorias/:clave?peso=` | médico | Una sola sección de la tabla para ese peso (se pasa al de la tabla que corresponde). 404 si la sección no existe |
| GET | `/api/libro/fichas` | médico | Índice de las fichas fuera de las tablas por peso, más las fórmulas por edad |
| GET | `/api/libro/fichas/:clave?peso=` | médico | Una sola ficha, con las dosis calculadas para ese peso. 404 si la ficha no existe |

El libro no se manda entero: la app pide primero el índice y después solo la sección que el médico abre, para el peso elegido.
| GET | `/api/atenciones?pacienteId=` | médico (obligatorio) o paciente (solo las suyas) | Historial, de la más nueva a la más vieja |
| POST | `/api/atenciones` | médico | Body `{ pacienteId, pesoKg, dosis: [{ medicamentoId, cantidad, hora }] }`. El peso se pasa al de la tabla del libro; valida que cada dosis esté dentro de lo que el libro indica para ese medicamento y ese peso; guarda la atención y actualiza el peso del paciente en una sola transacción. 201 |

## Probar la API sin la app (PowerShell)

```powershell
Invoke-RestMethod http://localhost:3000/api/health

# Login y token
$login = @{ email = "medico@kidose.com"; contrasena = "Medico123" } | ConvertTo-Json
$sesion = Invoke-RestMethod http://localhost:3000/api/auth/login -Method Post -ContentType "application/json" -Body $login
$h = @{ Authorization = "Bearer $($sesion.token)" }

# Leer medicamentos
Invoke-RestMethod "http://localhost:3000/api/libro/categorias" -Headers $h
Invoke-RestMethod "http://localhost:3000/api/libro/categorias/resucitacion?peso=14" -Headers $h

# Un pedido inválido devuelve 400 (acá falta el email)
$mal = @{ contrasena = "x" } | ConvertTo-Json
Invoke-RestMethod http://localhost:3000/api/auth/login -Method Post -ContentType "application/json" -Body $mal
```

## Modelos de datos (`prisma/schema.prisma`)

| Modelo | Para qué |
|---|---|
| `Usuario` | Datos comunes de toda cuenta: nombre, email, contraseña y DNI |
| `Administrador`, `Medico`, `Paciente` | Un usuario es de uno solo de estos tipos (misma clave que `Usuario`). Cada uno guarda solo sus propios datos, así ninguna columna queda en null |
| `EstadoCuenta`, `Hospital`, `Especialidad` | Tablas de valores que el médico y la atención referencian en vez de repetir el texto |
| `Matricula` | Registro de matrículas contra el que se verifica a los médicos (su especialidad sale de acá) |
| `PrincipioActivo`, `Alergeno`, `PacienteAlergia` | Sustancias del libro que se pueden cargar como alergia y su relación muchos a muchos con el paciente |
| `CodigoQr` | Código aleatorio con vencimiento que muestra el QR del paciente |
| `Categoria`, `Medicamento`, `Via`, `ViaCima`, `Unidad` | Secciones del libro, sus indicaciones y las tablas de valores que usan |
| `CategoriaNota`, `MedicamentoPrincipioActivo`, `MedicamentoViaCima` | Datos opcionales de la categoría y del medicamento: la fila existe solo si el dato existe |
| `FilaLibro` y `FilaDosisKg`, `FilaIndicar`, `FilaPreparar`, `FilaAdministrar`, `FilaAlerta`, `FilaCorreccion`, `FilaDetalle` | Lo que el libro imprime para cada medicamento y peso; cada texto opcional vive en su propia tabla |
| `Atencion`, `Dosis` | Historial: una atención (paciente, médico, hospital, peso) tiene muchas dosis suministradas (medicamento, cantidad, unidad, hora). El nombre, la vía y el detalle se leen del medicamento y del libro |

## Qué hace cada archivo

| Archivo | Responsabilidad |
|---|---|
| `src/index.ts` | Configuración de Express, montaje de rutas, errores 404/500 y arranque |
| `src/initDb.ts` | Datos iniciales (idempotente) |
| `src/datos-semilla.ts` | Identidad de cada indicación del libro y registro de matrículas |
| `data/libro.json`, `data/generales.json` | Contenido del libro (tablas por peso y resto) |
| `scripts/verificar-libro.ts` | Chequeo de las cuentas del libro |
| `src/prisma.ts` | Única instancia de `PrismaClient` |
| `src/auth.ts` | Token JWT, middleware de sesión y de roles (el rol se deduce de si el usuario es administrador, médico o paciente) |
| `src/validaciones.ts` | Validaciones hechas a mano (sin regex ni librerías) |
| `src/rutas/*.ts` | Un archivo por recurso |

## Checklist

- [ ] `npm run dev` deja la API escuchando en el puerto 3000
- [ ] `/api/health` devuelve `{ ok: true }`
- [ ] Login con las cuentas de prueba y rutas protegidas con token
- [ ] El registro de un médico queda pendiente y el admin lo aprueba
- [ ] `npx tsc --noEmit` y `npm run build` pasan sin errores
