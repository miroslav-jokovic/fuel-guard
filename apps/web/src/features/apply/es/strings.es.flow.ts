import type { Localized } from "../language";
import { sentenceCase } from "../sentenceCase";
import type { APPLY_FLOW_COPY } from "../strings.flow";
import { APPLY_PACKET_COPY_ES } from "./strings.es.packet";

/**
 * `strings.flow.ts` in Spanish (Q-AW11, C4). Same keys, checked by `satisfies`; the reasons are in
 * the English file. Drafted 2026-10-21 for the owner's review.
 */
export const APPLY_FLOW_COPY_ES = {
  permissionsReceived: {
    heading: "Tenemos sus autorizaciones",
    body: (carrier: string): string =>
      `Gracias. ${sentenceCase(carrier)} revisará su historial de manejo y de seguridad, y después le enviará la solicitud.`,
    note: "Por ahora no hay nada más que hacer. Le enviaremos por correo electrónico un enlace nuevo para la solicitud; este dejará de funcionar cuando llegue.",
  },

  partsLink: {
    photosHeading: (carrier: string): string => `Fotos para ${carrier}`,
    photosIntro: "Tome fotos de los documentos que tenga con usted. Cada foto se envía en cuanto la confirma.",
    photosDone: "Terminé",
    doneHeading: "Eso es todo por ahora",
    doneBody: (carrier: string): string => `Gracias. ${sentenceCase(carrier)} ya tiene lo que le pidió en este enlace.`,
    doneNote: "No hay nada más que hacer. Si el transportista necesita algo más, se comunicará con usted.",
  },

  askAgain: {
    heading: (carrier: string, n: number): string =>
      n === 1 ? `${sentenceCase(carrier)} tiene una pregunta para usted` : `${sentenceCase(carrier)} tiene ${n} preguntas para usted`,
    intro: (carrier: string): string =>
      `${sentenceCase(carrier)} está leyendo su solicitud y necesita esto de usted para continuar. Abra cada una, revise su respuesta y envíela.`,
    about: "Sobre",
    open: "Abrir mi respuesta",
    openAgain: "Abrirla de nuevo",
    send: "Enviar mi respuesta",
    sending: "Enviando…",
    failed: "Eso no se envió. Revise su señal e inténtelo de nuevo. Nada de lo que escribió se pierde.",
    asked: (carrier: string): string => `${sentenceCase(carrier)} preguntó`,
    done: "Listo — volver a la pregunta",
  },
  handoff: {
    send: (carrier: string): string => `Enviar a ${carrier}`,
    sending: "Enviando…",
    failed: "No se envió. Revise su señal e inténtelo de nuevo; nada de lo que escribió se pierde.",
    notSaved: "No se pudieron guardar sus últimas respuestas, así que no se envió nada. Revise su señal y oprima Enviar otra vez; siguen en esta página.",
    waitingHeading: "Tienen su solicitud",
    waitingBody: (carrier: string): string =>
      `${sentenceCase(carrier)} la está leyendo. Cuando terminen, se comunicarán con usted para que vaya a su oficina, donde la firmará.`,
    waitingNote:
      "Por el momento no hay nada más que hacer. Le avisaremos por correo electrónico cuando terminen; este enlace "
      + "le mostrará en qué va todo.",
  },

  signInOffice: {
    heading: "Su solicitud fue aprobada",
    body: (carrier: string): string =>
      `${sentenceCase(carrier)} leyó su solicitud. La firmará en su oficina, en la misma visita que su prueba de manejo y la orientación; se comunicarán con usted para que vaya, y le enviarán un enlace a su teléfono cuando esté allí.`,
    note: "Por ahora no hay nada más que hacer en este enlace. Nada de lo que llenó se ha perdido.",
  },

  signOff: {
    sevenDay: {
      heading: "Sus últimos siete días",
      intro: "Las horas que estuvo de servicio — manejando o trabajando — en cada uno de los siete días antes de hoy. Ponga 0 en un día que no trabajó.",
      day: (label: string): string => `Horas del ${label}`,
      relieved: "¿Cuándo fue la última vez que terminó su servicio?",
      relievedHint: "La fecha y la hora en que terminó de trabajar por última vez.",
      total: (hours: string): string => `Total: ${hours} horas`,
      missingHours: "Llene los siete días — 0 en un día que no trabajó.",
      missingRelieved: "Dé la fecha y la hora en que terminó su servicio por última vez.",
    },
    heading: "Lista para su firma",
    intro: (carrier: string): string =>
      `${sentenceCase(carrier)} leyó su solicitud. Revísela una vez más y fírmela; esta es la versión que va a su expediente.`,
    changedHeading: "Lo que cambió la empresa",
    changedIntro:
      "Corrigieron esto al revisar su solicitud. Léalo antes de firmar; si algo está mal, dígaselo antes de firmar.",
    changedNothing: "No cambiaron ninguna de sus respuestas.",
    was: "Usted puso",
    now: "Ahora dice",
    blank: "nada",
    replaced: "Reemplazaron esta respuesta por la que usted les dio. No se muestra aquí.",
    because: "Por qué la cambiaron",
    removedLater: "luego la quitaron",
    ssnNote:
      "Su número de Seguro Social se guarda aparte de sus otras respuestas, bajo llave. Solo se muestran sus últimos cuatro dígitos.",
    sign: "Firmar y enviar",
    signing: "Enviando…",
    blockedHeading: "Todavía no se puede enviar",
    blockedIntro: (carrier: string): string =>
      `${sentenceCase(carrier)} tiene que corregir esto en su solicitud antes de que usted pueda enviarla. Llámelos y vuelva a abrir este enlace cuando lo hayan hecho.`,
  },

  done: {
    heading: "Su solicitud fue entregada",
    body: (carrier: string): string =>
      `${sentenceCase(carrier)} la tiene, certificada a su nombre. Se comunicarán con usted sobre lo que sigue.`,
    reopen:
      "Puede cerrar esta página. Su enlace seguirá abriendo este mensaje, y no se puede usar para enviar una segunda solicitud.",
    download: "Descargar su copia",
    downloading: "Preparando su copia…",
    downloadNote:
      "Todo lo que llenó, todo lo que firmó, y un registro de cuándo y cómo lo firmó.",
    downloadFailed:
      "No se abrió en este momento. Inténtelo de nuevo en un momento, o pida a la empresa que le envíe una copia.",
    certificate: "Descargar su certificado de la prueba de manejo",
    certificateDownloading: "Preparando su certificado…",
    certificateNote: (testedOn: string): string =>
      `De su prueba de manejo del ${testedOn}. Guárdelo: es su copia del certificado de la empresa.`,
    certificateFailed:
      "No se abrió en este momento. Inténtelo de nuevo en un momento, o pida a la empresa una copia en papel.",
  },

  dead: {
    heading: "Este enlace no es válido",
    body: "Puede haber vencido, o la empresa puede haberlo reemplazado. Pida uno nuevo a la empresa que lo invitó.",
    finished: {
      heading: "Este enlace venció",
      body:
        "Usted completó todo lo que este enlace le pedía, y la empresa lo tiene: sus datos, sus documentos y sus autorizaciones. "
        + "Aquí no le quedaba nada más por hacer. La empresa se comunicará con usted sobre el siguiente paso; "
        + "si no ha sabido nada de ellos, pregunte a la persona que lo invitó.",
    },
    replaced: {
      heading: "Abra el enlace más reciente de la empresa",
      body:
        "Este enlace dejó de funcionar porque la empresa le envió uno más nuevo, como hace cuando su solicitud pasa a la siguiente parte. "
        + "Abra el mensaje de texto o correo más reciente de la empresa y continúe allí; no se pierde nada de lo que ya envió. "
        + "Si no encuentra un mensaje más nuevo, pregunte a la persona que lo invitó.",
    },
  },

  notOpen: {
    banner: (carrier: string): string =>
      `${sentenceCase(carrier)} todavía está terminando el texto de los documentos que acompañan esta solicitud, así que aún no se puede enviar. Llene lo que pueda; todo lo que escriba se guarda, y este enlace seguirá aquí.`,
    cannotSend:
      "Todavía no puede firmar esto, y la solicitud no se puede enviar hasta que la empresa publique el texto definitivo. Pregunte a la persona que lo invitó cuándo será.",
    sendLabel: "Todavía no se puede enviar",
  },

  consent: {
    heading: "Antes de empezar",
    intro: (carrier: string): string =>
      `${sentenceCase(carrier)} quiere enviarle esta solicitud, y tomar su firma en ella, de forma electrónica. La ley dice que usted tiene que aceptar eso primero, y que antes de hacerlo se le debe informar lo siguiente.`,
    action: "Acepto — continuar",
    working: "Un momento…",
    draftNotice:
      "Esta empresa todavía no ha publicado su texto definitivo, así que hoy no hay nada que aceptar. Puede seguir directamente con su solicitud.",
    failed: "Eso no se completó. Revise su señal e inténtelo de nuevo.",
  },

  ...APPLY_PACKET_COPY_ES,

  unlock: {
    heading: "Continúe donde se quedó",
    body: (carrier: string): string =>
      `Usted ya empezó esta solicitud para ${carrier}. Confirme su fecha de nacimiento y sus respuestas vuelven.`,
    label: "Su fecha de nacimiento",
    remember: "Este es mi teléfono. No me lo pregunte otra vez en él.",
    opening: "Abriendo su solicitud…",
    failed: "Eso no coincide con esta solicitud. Inténtelo de nuevo, o pida a la empresa un enlace nuevo y empiece de cero.",
    attemptsLeft: (n: number): string =>
      `Eso no coincide con esta solicitud. ${n === 1 ? "Una respuesta equivocada más" : `${n} respuestas equivocadas más`} y este enlace dejará de funcionar.`,
    lockedOut: (carrier: string): string =>
      `Esa fecha de nacimiento no coincidió demasiadas veces, así que este enlace dejó de funcionar. Nada de lo que hizo se pierde; pida a ${carrier} que le envíe de nuevo el enlace para firmar.`,
    checking: "Comprobando…",
    action: "Continuar",
    codeOffer: "¿Su fecha de nacimiento no funciona? Podemos enviarle un código.",
    codeByEmail: "Envíenme un código por correo",
    codeByText: "Envíenme un código por mensaje de texto",
    codeSent: (to: string, minutes: number): string => `Enviamos un código a ${to}. Sirve por ${minutes} minutos.`,
    codeLabel: "El código del mensaje",
    codeAction: "Abrir mi solicitud",
    codeRefused: "Ese código no coincide, o ya venció. Pida uno nuevo y use el más reciente.",
    codeHeld: {
      no_address: "No tenemos un correo para esta solicitud. Pruebe con un mensaje de texto, o pregunte a la empresa.",
      mail_disabled: "El correo no funciona en este momento. Pruebe con un mensaje de texto, o pregunte a la empresa.",
      no_consent: "Usted no aceptó recibir mensajes de texto, así que solo podemos enviarle el código por correo.",
      consent_revoked: "Usted nos pidió dejar de enviarle mensajes, así que solo podemos enviarle el código por correo.",
      no_number: "No tenemos un número para enviarle un mensaje. Pida el código por correo.",
      suppressed: "Este número pidió no recibir más mensajes. Pida el código por correo.",
      quiet_hours: "Es muy temprano o muy tarde para enviarle un mensaje. Pida el código por correo.",
    },
    codeFailed: "No se pudo enviar el código en este momento. Inténtelo de nuevo en un momento.",
    codeTooMany: "Ya le enviamos varios códigos. Use el más reciente, o inténtelo de nuevo en una hora.",
  },
} satisfies Localized<typeof APPLY_FLOW_COPY>;
