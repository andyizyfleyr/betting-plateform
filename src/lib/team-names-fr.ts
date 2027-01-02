/**
 * Noms d'équipes en français pour l'affichage des prédictions, dans
 * l'esprit des sites de référence francophones (type SofaScore FR).
 *
 * Le flux ESPN publie des noms anglais/originaux (« Internazionale »,
 * « Barcelona », « Genoa »…) qui rendent les titres de questions
 * bizarres pour un public francophone. Ce dictionnaire ne sert qu'à
 * l'affichage (`buildMatchPredictionTitle`) : les noms internes
 * stockés en base et utilisés pour les correspondances bookmaker
 * restent les noms bruts du flux.
 *
 * Correspondance insensible à la casse, aux accents et à la
 * ponctuation ; un nom absent du dictionnaire est retourné tel quel.
 */

function normalizeTeamKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " ")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const FRENCH_TEAM_NAMES: Record<string, string> = {
  // ===== Premier League : formes courtes usuelles en français =====
  "tottenham hotspur": "Tottenham",
  "brighton & hove albion": "Brighton",
  "brighton and hove albion": "Brighton",
  "afc bournemouth": "Bournemouth",
  "wolverhampton wanderers": "Wolves",
  "west ham united": "West Ham",
  "sunderland afc": "Sunderland",

  // ===== LaLiga =====
  "fc barcelona": "FC Barcelone",
  "barcelona": "FC Barcelone",
  "valencia cf": "Valence",
  "valencia": "Valence",
  "sevilla fc": "Séville",
  "sevilla": "Séville",
  "girona fc": "Gérone",
  "girona": "Gérone",
  "athletic club": "Athletic Bilbao",
  "athletic bilbao": "Athletic Bilbao",
  "rcd mallorca": "Majorque",
  "mallorca": "Majorque",

  // ===== Serie A : exonymes français =====
  "internazionale": "Inter Milan",
  "inter": "Inter Milan",
  "fc internazionale milano": "Inter Milan",
  "ac milan": "Milan AC",
  "milan": "Milan AC",
  "as roma": "AS Rome",
  "roma": "AS Rome",
  "genoa cfc": "Gênes",
  "genoa": "Gênes",
  "venezia fc": "Venise",
  "venezia": "Venise",
  "ssc napoli": "Naples",
  "napoli": "Naples",
  "bologna fc": "Bologne",
  "bologna": "Bologne",
  "parma calcio": "Parme",
  "parma": "Parme",
  "hellas verona": "Vérone",
  "verona": "Vérone",

  // ===== Bundesliga =====
  "fc bayern munchen": "Bayern Munich",
  "werder bremen": "Werder Brême",
  "sc freiburg": "Fribourg",
  "1. fsv mainz 05": "Mayence",
  "mainz": "Mayence",
  "fc augsburg": "Augsbourg",
  "augsburg": "Augsbourg",
  "hamburger sv": "Hambourg",
  "hamburg": "Hambourg",
  "1. fc koln": "FC Cologne",
  "fc koln": "FC Cologne",

  // ===== Ligue 1 : formes courtes =====
  "aj auxerre": "Auxerre",
  "stade brestois 29": "Brest",
  "fc lorient": "Lorient",
  "le havre ac": "Le Havre",
  "fc metz": "Metz",
  "estac troyes": "Troyes",
  "ogc nice": "Nice",
  "toulouse fc": "Toulouse",
  "angers sco": "Angers",
  "rc lens": "Lens",

  // ===== Liga Portugal =====
  "sl benfica": "Benfica",
  "sc braga": "Braga",
  "vitoria guimaraes": "Vitória Guimarães",
  "famalicao": "Famalicão",

  // ===== Eredivisie =====
  "ajax": "Ajax Amsterdam",
  "fc twente": "Twente",
  "fc utrecht": "Utrecht",
  "fc groningen": "Groningue",
  "sc heerenveen": "Heerenveen",
  "nec nijmegen": "NEC Nimègue",

  // ===== Sélections (coupes des nations) =====
  "ivory coast": "Côte d'Ivoire",
  "cape verde": "Cap-Vert",
  "cape verde islands": "Cap-Vert",
  "south korea": "Corée du Sud",
  "united states": "États-Unis",
  "netherlands": "Pays-Bas",
  "england": "Angleterre",
  "scotland": "Écosse",
  "wales": "Pays de Galles",
  "turkey": "Turquie",
  "germany": "Allemagne",
  "spain": "Espagne",
  "italy": "Italie",
  "belgium": "Belgique",
  "switzerland": "Suisse",
  "austria": "Autriche",
  "denmark": "Danemark",
  "sweden": "Suède",
  "norway": "Norvège",
  "poland": "Pologne",
  "croatia": "Croatie",
  "greece": "Grèce",
  "hungary": "Hongrie",
  "romania": "Roumanie",
  "bulgaria": "Bulgarie",
  "serbia": "Serbie",
  "slovenia": "Slovénie",
  "slovakia": "Slovaquie",
  "ireland": "Irlande",
  "iceland": "Islande",
  "finland": "Finlande",
};

const FRENCH_TEAM_BY_KEY = new Map<string, string>(
  Object.entries(FRENCH_TEAM_NAMES).map(([k, v]) => [normalizeTeamKey(k), v])
);

/** Nom d'équipe en français pour l'affichage ; inchangé si non répertorié. */
export function frenchTeamName(name: string): string {
  if (!name) return name;
  return FRENCH_TEAM_BY_KEY.get(normalizeTeamKey(name)) ?? name;
}
