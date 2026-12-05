/**
 * Catálogo real de EUROCASAS.
 *
 * Fuente: hoja "Departamentos", "Tarifas_y_Condiciones", "Calendarios_iCal",
 * "Metodos_Pago" y "fotos" del Drive de EUROCASAS (diciembre 2026).
 *
 * Nota de capacidad: la hoja "Departamentos" trae 4 en capacidad_maxima, pero la
 * hoja de fichas publicadas (Huespedes_landing / Capacidad_confirmada) y el
 * prompt maestro fijan el máximo en 2 huéspedes. Se usa 2.
 */

export type CatalogApartment = {
  codigo: string;
  slug: string;
  nombre: string;
  distrito: string;
  direccion: string;
  referencia: string;
  descripcion: string;
  capacidad: number;
  habitaciones: number;
  camas: number;
  banos: number;
  precio: number;
  limpieza: number;
  moneda: string;
  minNoches: number;
  amenidades: string[];
  mapaUrl: string;
  webUrl: string;
  fotos: string[];
  fuentes: Array<{ fuente: string; url: string }>;
};

export const CATALOG: CatalogApartment[] = [
  {
    codigo: "EC-LIN-606",
    slug: "lince-606-piscina",
    nombre: "Departamento amoblado en Lince Lima con piscina | Alquiler temporal",
    distrito: "Lince",
    direccion: "Lince, Lima",
    referencia: "Ver ubicación en el mapa",
    descripcion:
      "Departamento amoblado de 55 m² en Lince, con piscina, cochera en sótano y vigilancia 24 h. Sala-comedor, cocina americana equipada con isla bar, walking closet y lavaseca.",
    capacidad: 2,
    habitaciones: 1,
    camas: 1,
    banos: 1,
    precio: 120,
    limpieza: 60,
    moneda: "PEN",
    minNoches: 3,
    amenidades: [
      "Wi-Fi",
      "Piscina",
      "Cochera en sótano (gratuita)",
      "Cocina americana equipada con isla bar",
      "Sala-comedor",
      "Lavaseca",
      "Walking closet",
      "Secador de cabello",
      "Artículos de baño",
      "Vista a la ciudad",
      "Vigilancia 24 h",
      "Videovigilancia",
    ],
    mapaUrl: "https://maps.app.goo.gl/YkwueCCTJ9q2fd6U8",
    webUrl:
      "https://eurocasas.net/accommodation/departamento-amoblado-lince-lima-estancias-cortas-por-dias-606/",
    fotos: [
      "https://drive.google.com/uc?export=download&id=1su9Kk6dmJqqpFoReGgGxlcKulQWx51L8",
      "https://drive.google.com/uc?export=download&id=1dx8bhxLC3lwPMok0Ue7r34sWJNiM6-_o",
      "https://drive.google.com/uc?export=download&id=1oN3jr_olRcP2bb3pQuHYrN7lfqIW9uRo",
    ],
    fuentes: [
      {
        fuente: "Booking",
        url: "https://ical.booking.com/v1/export?t=baa62b52-0cac-4ee4-82e8-c410d20ea3e1",
      },
      {
        fuente: "Airbnb",
        url: "https://it.airbnb.com/calendar/ical/53912119.ics?t=fc1226e1e8a84ded85a5cc310a45e44e",
      },
      {
        fuente: "Eurocasas",
        url: "https://eurocasas.net/?feed=mphb.ics&accommodation_id=80",
      },
    ],
  },
  {
    codigo: "EC-LIN-POOL-202",
    slug: "lince-202-pool",
    nombre:
      "Departamento moderno amoblado en Lince Lima para estancias cortas por días con piscina",
    distrito: "Lince",
    direccion: "Lince, Lima",
    referencia: "Ver ubicación en el mapa",
    descripcion:
      "Departamento moderno de 50 m² en Lince, con piscina, gimnasio, coworking, balcón y sala parrillera. Dos baños, cocina americana y estacionamiento gratuito.",
    capacidad: 2,
    habitaciones: 1,
    camas: 1,
    banos: 2,
    precio: 120,
    limpieza: 60,
    moneda: "PEN",
    minNoches: 3,
    amenidades: [
      "Wi-Fi",
      "Piscina",
      "Gimnasio",
      "Coworking",
      "Sala parrillera / SUM",
      "Balcón",
      "Cocina americana",
      "Sala-comedor",
      "Lavaseca",
      "Estacionamiento gratuito",
      "Vista a la ciudad",
      "Vigilancia 24 h",
      "Videovigilancia",
    ],
    mapaUrl: "https://maps.app.goo.gl/zrQB884Lag3SEuJj7",
    webUrl:
      "https://eurocasas.net/accommodation/alquiler-departamento-amoblado-moderno-lince-lima-por-dias-estancias-cortas-con-piscina/",
    fotos: [
      "https://drive.google.com/uc?export=download&id=1D_ExNhNdnXMcYBYaWxCBjpBNOmc9yzII",
      "https://drive.google.com/uc?export=download&id=1IolsEFappCCUIGmA_iNk7-Z-X8JjzixQ",
      "https://drive.google.com/uc?export=download&id=1ii4hmv8QehAOmToH1eTfpD-_KHGBgtWu",
    ],
    fuentes: [
      {
        fuente: "Booking",
        url: "https://ical.booking.com/v1/export?t=cd1a8c88-e80e-44c3-9703-0827ae8b9f09",
      },
      {
        fuente: "Airbnb",
        url: "https://it.airbnb.com/calendar/ical/1013427568982708407.ics?t=65996a56e8a247de9c6392da1810fd93",
      },
      {
        fuente: "Eurocasas",
        url: "https://eurocasas.net/?feed=mphb.ics&accommodation_id=100",
      },
    ],
  },
  {
    codigo: "EC-SI-405",
    slug: "san-isidro-405",
    nombre: "Alquiler departamento amoblado en San Isidro Lima para estancias cortas",
    distrito: "San Isidro",
    direccion: "San Isidro, Lima",
    referencia: "Ver ubicación en el mapa",
    descripcion:
      "Departamento amoblado de 45 m² en San Isidro, con sala-comedor, cocina equipada, TV y lavaseca. Vista interna y vigilancia 24 h.",
    capacidad: 2,
    habitaciones: 1,
    camas: 1,
    banos: 1,
    precio: 120,
    limpieza: 60,
    moneda: "PEN",
    minNoches: 3,
    amenidades: [
      "Wi-Fi",
      "Cocina equipada",
      "TV",
      "Sala-comedor",
      "Lavaseca",
      "Secador de cabello",
      "Artículos de baño",
      "Vista interna",
      "Vigilancia 24 h",
      "Videovigilancia",
    ],
    mapaUrl: "https://maps.app.goo.gl/KFENrzDFH8ES4aTk8",
    webUrl:
      "https://eurocasas.net/accommodation/departamento-amoblado-san-isidro-lima-estancias-cortas-por-dias-405/",
    fotos: [
      "https://drive.google.com/uc?export=download&id=19j4vTsBok29DXSEAl0wpMr1X7Ga7HifM",
      "https://drive.google.com/uc?export=download&id=1ZMKiCLPRsX6rZAUd06kYTlQeI4rIebh7",
      "https://drive.google.com/uc?export=download&id=1LYG1tUI-xSuB8MuqaQFS0vcLaRr5EooE",
    ],
    fuentes: [
      {
        fuente: "Booking",
        url: "https://ical.booking.com/v1/export?t=5d3f3c31-0bec-4597-aacb-ceb47360dc5c",
      },
      {
        fuente: "Airbnb",
        url: "https://it.airbnb.com/calendar/ical/1013449843818448739.ics?t=1edc0d86f7f748acbf5bbfcd8c28b729",
      },
      {
        fuente: "Eurocasas",
        url: "https://eurocasas.net/?feed=mphb.ics&accommodation_id=111",
      },
    ],
  },
  {
    codigo: "EC-LIN-906",
    slug: "lince-906-vista",
    nombre: "Departamento amoblado en Lince Lima para estancias cortas con vista",
    distrito: "Lince",
    direccion: "Lince, Lima",
    referencia: "Ver ubicación en el mapa",
    descripcion:
      "Departamento amoblado de 45 m² en Lince, con balcón, terraza con sala bar, gimnasio, coworking y cochera gratuita. TV de 55 pulgadas y ducha española con vidrio templado.",
    capacidad: 2,
    habitaciones: 1,
    camas: 1,
    banos: 1,
    precio: 120,
    limpieza: 60,
    moneda: "PEN",
    minNoches: 3,
    amenidades: [
      "Wi-Fi",
      "Gimnasio",
      "Coworking",
      "Balcón",
      "Terraza con sala bar",
      "TV 55 pulgadas",
      "Cocina americana equipada",
      "Lavaseca",
      "Estacionamiento gratuito",
      "Ducha española con vidrio templado",
      "Vista a la ciudad",
      "Vigilancia 24 h",
      "Videovigilancia",
    ],
    mapaUrl: "https://maps.app.goo.gl/8GdNtR1AHFQrjySi8",
    webUrl:
      "https://eurocasas.net/accommodation/departamento-amoblado-lince-lima-estancias-cortas-por-dias-906/",
    fotos: [
      "https://drive.google.com/uc?export=download&id=1-wS6hY3VHHS8puA-dohWBebFEmcOW8b6",
      "https://drive.google.com/uc?export=download&id=1HshdvD5UZ9xskW09UGR8IvDegzZl0boJ",
      "https://drive.google.com/uc?export=download&id=1uH_JyuUNlEtd4tMPG1KqVVcPqPTWEsQ5",
    ],
    fuentes: [
      {
        fuente: "Booking",
        url: "https://ical.booking.com/v1/export?t=01de5509-4523-41eb-b3e3-d69e4f98f14c",
      },
      {
        fuente: "Airbnb",
        url: "https://it.airbnb.com/calendar/ical/1504675813715029612.ics?t=e9eb10fca13146c78182ed899bc61103",
      },
      {
        fuente: "Eurocasas",
        url: "https://eurocasas.net/?feed=mphb.ics&accommodation_id=1949",
      },
    ],
  },
  {
    codigo: "EC-LIN-1201",
    slug: "lince-1201-panoramica",
    nombre: "Departamento amoblado en Lince Lima con vista panorámica para estancias cortas",
    distrito: "Lince",
    direccion: "Lince, Lima",
    referencia: "Ver ubicación en el mapa",
    descripcion:
      "Departamento amoblado de 45 m² en Lince, con gimnasio, coworking, cocina equipada y cochera gratuita. Vista interna (campo técnico) y vigilancia 24 h.",
    capacidad: 2,
    habitaciones: 1,
    camas: 1,
    banos: 1,
    precio: 120,
    limpieza: 60,
    moneda: "PEN",
    minNoches: 3,
    amenidades: [
      "Wi-Fi",
      "Gimnasio",
      "Coworking",
      "Cocina equipada",
      "TV",
      "Lavaseca",
      "Estacionamiento gratuito",
      "Secador de cabello",
      "Artículos de baño",
      "Vista interna (campo técnico)",
      "Vigilancia 24 h",
      "Videovigilancia",
    ],
    mapaUrl: "https://maps.app.goo.gl/8GdNtR1AHFQrjySi8",
    webUrl:
      "https://eurocasas.net/accommodation/departamento-amoblado-lince-lima-estancias-cortas-por-dias-1201/",
    fotos: [
      "https://drive.google.com/uc?export=download&id=1WyYkG-LatpELeJynrKEz9DopQRm5rKB0",
      "https://drive.google.com/uc?export=download&id=1tpUn748ekI5jcvTITzLADBBb8Nc85Wyo",
      "https://drive.google.com/uc?export=download&id=1dNzQidsWYdPzr7N7c_CX2FzhxSn-QvNL",
    ],
    fuentes: [
      {
        fuente: "Booking",
        url: "https://ical.booking.com/v1/export?t=551d5c1c-0b71-4fe9-95e4-4d3093a00ff2",
      },
      {
        fuente: "Airbnb",
        url: "https://it.airbnb.com/calendar/ical/1504660236811516732.ics?t=9f7507480c784206a4cf2e9afb3a7db9",
      },
      {
        fuente: "Eurocasas",
        url: "https://eurocasas.net/?feed=mphb.ics&accommodation_id=2048",
      },
    ],
  },
  {
    codigo: "EC-SI-EXEC-702",
    slug: "san-isidro-exec-702",
    nombre: "EuroCasas Executive San Isidro | alquiler por días, semanas y meses",
    distrito: "San Isidro",
    direccion: "San Isidro, Lima",
    referencia: "Ver ubicación en el mapa",
    descripcion:
      "Departamento ejecutivo de 45 m² en San Isidro, con balcón, terraza, gimnasio, coworking y cochera gratuita. Alquiler por días, semanas y meses.",
    capacidad: 2,
    habitaciones: 1,
    camas: 1,
    banos: 1,
    precio: 160,
    limpieza: 60,
    moneda: "PEN",
    minNoches: 3,
    amenidades: [
      "Wi-Fi",
      "Gimnasio",
      "Coworking",
      "Balcón",
      "Terraza",
      "Lavaseca",
      "Estacionamiento gratuito",
      "Secador de cabello",
      "Vista a la ciudad",
      "Vigilancia 24 h",
      "Videovigilancia",
      "Alquiler por días, semanas y meses",
    ],
    mapaUrl: "https://maps.app.goo.gl/Af953pG4gvifMmRZ9",
    webUrl: "https://eurocasas.net/accommodation/san-isidro-departamemto2/",
    fotos: [
      "https://drive.google.com/uc?export=download&id=1kt4GIUWSzT8ErCht__3Nj6y2qU6eCJT4",
      "https://drive.google.com/uc?export=download&id=15jjKFeCRUgY9mdMqRiRecPo5QI8Sv0-1",
      "https://drive.google.com/uc?export=download&id=1jFNs6jAB9_c76EXfDnr9HXN9jiR4_L7l",
    ],
    fuentes: [
      {
        fuente: "Airbnb",
        url: "https://it.airbnb.com/calendar/ical/1735900788045938564.ics?t=5c2951a3a4594252be5f0eeebf99129a",
      },
    ],
  },
];

export type PaymentMethodSeed = {
  metodo: string;
  entidad: string;
  titular: string;
  numero: string;
  instrucciones: string;
  moneda: string;
  orden: number;
};

export const PAYMENT_METHODS: PaymentMethodSeed[] = [
  {
    metodo: "Yape",
    entidad: "BCP",
    titular: "Ernesto Mazuelos Lavalle",
    numero: "956 329 417",
    instrucciones: "Billetera digital Yape. Envía la captura del yapeo por WhatsApp.",
    moneda: "PEN",
    orden: 1,
  },
  {
    metodo: "Plin",
    entidad: "BBVA",
    titular: "Ernesto Mazuelos Lavalle",
    numero: "957 329 417",
    instrucciones: "Billetera digital Plin. Envía la captura del abono por WhatsApp.",
    moneda: "PEN",
    orden: 2,
  },
  {
    metodo: "Transferencia BBVA (soles)",
    entidad: "BBVA",
    titular: "Ernesto Mazuelos Lavalle",
    numero: "0011-0486-0200947790",
    instrucciones: "Cuenta corriente en soles. CCI: 01148600020094779088. Envía el voucher por WhatsApp.",
    moneda: "PEN",
    orden: 3,
  },
  {
    metodo: "Transferencia BBVA (dólares)",
    entidad: "BBVA",
    titular: "Ernesto Mazuelos Lavalle",
    numero: "0011-0180-0200410521",
    instrucciones: "Cuenta corriente en dólares. CCI: 01118000020041052175. Envía el voucher por WhatsApp.",
    moneda: "USD",
    orden: 4,
  },
];
