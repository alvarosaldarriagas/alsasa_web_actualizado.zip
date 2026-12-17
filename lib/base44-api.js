const BASE44_PUBLIC_API =
  process.env.ALSASA_BASE44_API_URL ||
  process.env.NEXT_PUBLIC_ALSASA_API ||
  "https://alsasa-crm-9f762688.base44.app/functions/publicApi";

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function normalizeImages(images) {
  if (!Array.isArray(images)) return [];
  return images
    .map((image) =>
      typeof image === "string"
        ? image
        : image?.url || image?.src || image?.file_url || ""
    )
    .filter(Boolean);
}

export function normalizePropertyCode(value) {
  let code = String(value || "").trim();
  try {
    code = decodeURIComponent(code);
  } catch {
    // Conserva el valor original si llega una codificación incompleta.
  }
  const legacyMatch = code.match(/^ID:\s*(A\d+)$/i);
  if (legacyMatch) return legacyMatch[1].toUpperCase();
  return /^A\d+$/i.test(code) ? code.toUpperCase() : code;
}

// Solo retira la línea de ID si repite el código oficial. Conserva el resto del anuncio.
function publicDescription(description, publicCode) {
  const text = String(description || "");
  if (!publicCode) return text;
  return text.split(/\r?\n/).filter(line => {
    const match = line.trim().match(/^(?:ID|D)\s*:?\s*A\s*(\d+)$/i);
    return !match || "A" + match[1] !== publicCode;
  }).join("\n").trim();
}

// En A1175 el único campo numérico corresponde al terreno. La segunda
// medida se publica solo mientras la ficha respalde el par confirmado.
function separateAreas(code, property) {
  if (code !== "A1175") return null;
  const text = String(property.description || "");
  const land = [...text.matchAll(/área del terreno\s*:\s*([\d.,]+)\s*m[²2]/gi)];
  const built = [...text.matchAll(/área construida\s*:\s*([\d.,]+)\s*m[²2]/gi)];
  if (Number(property.square_feet) !== 2600 || land.length !== 1 || built.length !== 1 ||
      !["2.600", "2600"].includes(land[0][1]) || built[0][1] !== "600") return [];
  return [
    { label: "Terreno", value: "2.600 m²" },
    { label: "Área Construida", value: "600 m²" },
  ];
}

function mapProperty(property) {
  const gallery = normalizeImages(property.images);
  const customId = normalizePropertyCode(property.custom_id);
  const publicCode = /^A\d{4,8}$/.test(customId) ? customId : "";
  const numericPrice = Number(property.price);
  const price = Number.isFinite(numericPrice)
    ? new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 }).format(numericPrice)
    : "Consultar";
  const listingType = String(property.listing_type || "").toLowerCase();
  const action = ["rent", "rental", "renta", "arriendo", "arrendar"].includes(listingType)
    ? "Arriendo"
    : ["sale", "venta", "sell"].includes(listingType)
      ? "Venta"
      : property.listing_type || "Consultar";

  return {
    id: customId || property.id,
    base44Id: property.id,
    customId,
    publicCode,
    title: property.title || "Propiedad ALSASA",
    link: `/propiedad/${customId || property.id}`,
    image: gallery[0] || "",
    gallery,
    price,
    separateAreas: separateAreas(publicCode, property),
    area: property.square_feet ?? "Consultar",
    beds: property.bedrooms ?? "—",
    baths: property.bathrooms ?? "—",
    location: property.public_location || "Medellín y área metropolitana",
    action,
    content:
      escapeHtml(publicDescription(property.description, publicCode)).replaceAll("\n", "<br />") ||
      "Solicita información detallada a un asesor de ALSASA.",
    source: "base44",
  };
}

async function request(path = "", allowNotFound = false) {
  const response = await fetch(`${BASE44_PUBLIC_API}${path}`, {
    headers: { Accept: "application/json" },
    // Detail availability must reflect CRM withdrawals immediately. Next's
    // background revalidation does not replace a cached 200 with a 404.
    ...(allowNotFound ? { cache: "no-store" } : { next: { revalidate: 300 } }),
  });
  if (allowNotFound && response.status === 404) return null;
  if (!response.ok) throw new Error(`Base44 respondió ${response.status}`);
  return response.json();
}

export async function getBase44Properties() {
  const payload = await request();
  const records = Array.isArray(payload)
    ? payload
    : payload?.properties ?? payload?.data ?? payload?.items;
  if (!Array.isArray(records)) {
    throw new Error("Base44 no devolvió propiedades públicas");
  }
  return records.filter(record => record?.status === "available" && record.web_visible !== false).map(mapProperty);
}

export async function getBase44PropertyById(id) {
  const normalizedId = normalizePropertyCode(id);
  const parameter = /^[a-f0-9]{24}$/i.test(normalizedId) ? "id" : "custom_id";
  const payload = await request(`?action=detail&${parameter}=${encodeURIComponent(normalizedId)}`, true);
  if (payload === null) return null;
  const record = payload?.property || payload?.data || payload;
  if (!record?.id) throw new Error("Base44 no devolvió la propiedad solicitada");
  if (record.status !== "available" || record.web_visible === false) return null;
  return mapProperty(record);
}
