import type { ToolName } from "../tools/index.js";

export type ToolSchema = {
  type: "function";
  function: {
    name: ToolName;
    description: string;
    parameters: Record<string, unknown>;
  };
};

const str = (description: string) => ({ type: "string", description });
const date = (description: string) => ({ type: "string", description: `${description} Formato AAAA-MM-DD.` });

export const toolSchemas: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: "buscar_catalogo",
      description:
        "Devuelve los departamentos activos del catálogo oficial, opcionalmente filtrados por distrito y capacidad. Úsala siempre que el cliente pida opciones, precios referenciales o un distrito.",
      parameters: {
        type: "object",
        properties: {
          distrito: str("Distrito solicitado por el cliente, tal como lo escribió."),
          huespedes: { type: "integer", description: "Filtra por capacidad solicitada. Máximo 2 huéspedes." },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "ver_departamento",
      description:
        "Devuelve la ficha oficial de un departamento (características, servicios, capacidad, tarifa referencial). Úsala cuando el cliente elija una opción o pida detalles.",
      parameters: {
        type: "object",
        properties: {
          referencia:
            str("Número de la última lista mostrada, código (EC-001), slug o nombre exacto del departamento."),
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "enviar_fotos",
      description:
        "Envía las fotografías oficiales del departamento seleccionado, en orden, antes del mensaje de texto. Úsala cuando el cliente pida fotos o imágenes.",
      parameters: {
        type: "object",
        properties: {
          referencia: str("Opcional: número del último catálogo, código, slug o nombre. Si se omite usa el seleccionado."),
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cotizar",
      description:
        "Calcula la cotización oficial de una estadía (noches, tarifa, limpieza, total) y valida fechas y estadía mínima. No verifica disponibilidad.",
      parameters: {
        type: "object",
        properties: {
          referencia: str("Opcional: código/número/nombre. Si se omite usa el departamento seleccionado."),
          checkin: date("Fecha de ingreso."),
          checkout: date("Fecha de salida."),
        },
        required: ["checkin", "checkout"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "consultar_disponibilidad",
      description:
        "Verifica disponibilidad real (reservas internas + calendarios externos) y capacidad, y genera el resumen con token de confirmación. Obligatoria antes de cualquier pre-reserva.",
      parameters: {
        type: "object",
        properties: {
          referencia: str("Opcional: código/número/nombre. Si se omite usa el departamento seleccionado."),
          checkin: date("Fecha de ingreso."),
          checkout: date("Fecha de salida."),
          huespedes: { type: "integer", description: "Cantidad positiva indicada expresamente por el cliente (máximo 2); no asumir 1 si falta." },
        },
        required: ["checkin", "checkout", "huespedes"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "crear_prereserva",
      description:
        "Registra la pre-reserva SOLO si el cliente confirmó expresamente el resumen del turno anterior. Exige el token devuelto por consultar_disponibilidad y el nombre completo.",
      parameters: {
        type: "object",
        properties: {
          confirmation_token: str("Token devuelto por consultar_disponibilidad."),
          nombre: str("Nombre y apellidos del cliente."),
        },
        required: ["confirmation_token", "nombre"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "consultar_reserva",
      description:
        "Consulta el estado real de una pre-reserva o reserva por su código (o la última del contexto si el cliente no lo repite). Úsala cuando el cliente pregunte por su reserva o pago.",
      parameters: {
        type: "object",
        properties: { codigo: str("Código de la reserva, por ejemplo EC-AB12CD. Opcional si ya está en el contexto.") },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cancelar_prereserva",
      description:
        "Cancela una pre-reserva en estado pendiente_pago. Requiere confirmación expresa. Nunca cancela reservas confirmadas o en revisión de pago: en esos casos deriva.",
      parameters: {
        type: "object",
        properties: {
          codigo: str("Código de la pre-reserva. Opcional si ya está en el contexto."),
          confirmado: { type: "boolean", description: "true solo si el cliente confirmó expresamente la cancelación." },
        },
        required: ["confirmado"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "metodos_pago",
      description:
        "Devuelve los métodos de pago autorizados y sus instrucciones. Si no hay ninguno configurado, no inventes datos: deriva a un asesor.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "registrar_comprobante",
      description:
        "Registra el comprobante recibido para una pre-reserva pendiente de pago y la pasa a revisión. No confirma el pago.",
      parameters: {
        type: "object",
        properties: {
          codigo: str("Código de la pre-reserva."),
          referencia: str("URL o identificador del archivo recibido."),
        },
        required: ["codigo"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "derivar_asesor",
      description:
        "Deriva la conversación a un asesor humano y registra el motivo y el contexto. Obligatoria en los casos que requieren intervención humana.",
      parameters: {
        type: "object",
        properties: {
          motivo: str("Motivo de la derivación."),
          resumen: str("Resumen del caso con los datos relevantes ya recopilados."),
        },
        required: ["motivo"],
        additionalProperties: false,
      },
    },
  },
];
