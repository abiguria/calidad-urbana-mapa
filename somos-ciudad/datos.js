// Colores según el manual de identidad (ejes y tipos de reporte).
// SOMOS CIUDAD: catálogo de ejes y categorías (versión 0.1 del prototipo).
// Cada categoría: id, texto corto bajo el ícono, ícono (Maki "m-" o Temaki "t-"), etiqueta OSM cuando existe.
window.CATALOGO = {
  version: "0.8",
  ejes: [
    { id: "caminar", nombre: "Caminando", color: "#FF7A00", icono: "t-pedestrian", categorias: [
      { id: "banqueta", txt: "Banqueta mala o sin banqueta", ic: "t-pedestrian", osm: "sidewalk=no / smoothness=bad" },
      { id: "obstaculo", txt: "Obstáculo en banqueta", ic: "m-barrier", osm: null },
      { id: "cruce", txt: "Cruce peatonal", ic: "t-pedestrian_crosswalk", osm: "highway=crossing" },
      { id: "pasarela", txt: "Pasarela o desnivel", ic: "m-bridge", osm: "highway=footway + bridge/tunnel" },
      { id: "escalinata", txt: "Escalinata o pasaje", ic: "m-entrance", osm: "highway=steps" },
      { id: "rampa", txt: "Rampa o bordillo", ic: "t-kerb-lowered", osm: "kerb=lowered/raised" },
      { id: "oscuro", txt: "Tramo oscuro de noche", ic: "t-bulb3", osm: "lit=no" },
      { id: "peatonal", txt: "Calle peatonal o paseo", ic: "t-sign_and_pedestrian", osm: "highway=pedestrian" },
      { id: "senal", txt: "Señalización y orientación", ic: "m-information", osm: "information=board/map" },
      { id: "otro_caminar", txt: "Otro", ic: "m-marker", osm: null, otro: true }
    ]},
    { id: "vehiculo", nombre: "Vehículo", color: "#FFD400", ci: "#0B1F3B", icono: "m-car", aviso: "Reporta solo con el vehículo detenido o si vas de pasajero.", categorias: [
      { id: "bache", txt: "Bache", ic: "m-caution", osm: null },
      { id: "semaforo", txt: "Semáforo dañado o mal sincronizado", ic: "t-traffic_signals", osm: "highway=traffic_signals" },
      { id: "senal_vial", txt: "Señal vial que falta o confunde", ic: "t-stop", osm: "traffic_sign=*" },
      { id: "riesgo_vial", txt: "Punto de accidentes o riesgo", ic: "m-road-accident", osm: null },
      { id: "congestion", txt: "Congestión recurrente", ic: "m-car", osm: null },
      { id: "mal_estacionado", txt: "Estacionamiento indebido", ic: "m-parking", osm: null },
      { id: "tumulo", txt: "Túmulo o reductor de velocidad", ic: "m-roadblock", osm: "traffic_calming=bump" },
      { id: "parqueo", txt: "Parqueo público", ic: "m-parking-garage", osm: "amenity=parking" },
      { id: "otro_vehiculo", txt: "Otro", ic: "m-marker", osm: null, otro: true }
    ]},
    { id: "bici", nombre: "Bici y micromovilidad", color: "#0A58FF", icono: "m-bicycle", categorias: [
      { id: "ciclovia", txt: "Ciclovía o carril bici", ic: "m-bicycle", osm: "highway=cycleway" },
      { id: "parqueo_bici", txt: "Parqueo de bicis", ic: "t-bicycle_structure", osm: "amenity=bicycle_parking" },
      { id: "renta_bici", txt: "Bici pública o renta", ic: "m-bicycle-share", osm: "amenity=bicycle_rental" },
      { id: "peligro_bici", txt: "Punto peligroso para bici", ic: "m-danger", osm: null },
      { id: "ruta_bici", txt: "Ruta usada sin infraestructura", ic: "m-racetrack-cycling", osm: null },
      { id: "otro_bici", txt: "Otro", ic: "m-marker", osm: null, otro: true }
    ]},
    { id: "transporte", nombre: "Transporte público", color: "#8B5CF6", icono: "m-bus", categorias: [
      { id: "parada", txt: "Parada de bus", ic: "t-transit_shelter", osm: "highway=bus_stop" },
      { id: "parada_informal", txt: "Parada informal", ic: "m-bus", osm: null },
      { id: "estacion", txt: "Estación (Transmetro, TuBus)", ic: "t-transit", osm: "public_transport=station" },
      { id: "conexion", txt: "Punto de conexión", ic: "t-taxi_stand", osm: "amenity=taxi / parking" },
      { id: "espera", txt: "Esperan sin sombra o en la calle", ic: "m-shelter", osm: null },
      { id: "otro_transporte", txt: "Otro", ic: "m-marker", osm: null, otro: true }
    ]},
    { id: "verde", nombre: "Espacios verdes y públicos", color: "#22C58B", icono: "m-park", categorias: [
      { id: "arbol", txt: "Árbol", ic: "m-park", osm: "natural=tree" },
      { id: "parque", txt: "Parque o plaza", ic: "m-park-alt1", osm: "leisure=park / place=square" },
      { id: "juegos", txt: "Juegos infantiles", ic: "m-playground", osm: "leisure=playground" },
      { id: "banca", txt: "Banca", ic: "t-bench", osm: "amenity=bench" },
      { id: "descuidada", txt: "Área verde descuidada", ic: "m-natural", osm: null },
      { id: "lote", txt: "Lote con potencial público", ic: "m-landuse", osm: null },
      { id: "otro_verde", txt: "Otro", ic: "m-marker", osm: null, otro: true }
    ]},
    { id: "servicios", nombre: "Servicios públicos", color: "#0B1F3B", icono: "m-town-hall", categorias: [
      { id: "luminaria", txt: "Luminaria", ic: "t-bulb", osm: "highway=street_lamp" },
      { id: "drenaje", txt: "Tragante o inundación", ic: "m-water", osm: "manhole=drain" },
      { id: "basurero", txt: "Basurero", ic: "m-waste-basket", osm: "amenity=waste_basket" },
      { id: "basura", txt: "Basura acumulada", ic: "t-waste", osm: null },
      { id: "poste", txt: "Poste y cableado", ic: "t-utility_pole", osm: "power=pole / man_made=utility_pole" },
      { id: "agua", txt: "Agua potable o chorro", ic: "m-drinking-water", osm: "amenity=drinking_water" },
      { id: "bano", txt: "Baño público", ic: "m-toilet", osm: "amenity=toilets" },
      { id: "servicio", txt: "Escuela, salud o mercado", ic: "m-school", osm: "amenity=school/clinic/marketplace" },
      { id: "otro_servicios", txt: "Otro", ic: "m-marker", osm: null, otro: true }
    ]}
  ],
  tipos: [
    { id: "problema", txt: "Problema", color: "#DB4A40", marca: "!" },
    { id: "funciona", txt: "Funciona bien", color: "#1D8A57", marca: "✓" },
    { id: "propuesta", txt: "Propuesta", color: "#0A58FF", marca: "+" }
  ],
  gravedad: [
    { id: 1, txt: "Molesta" },
    { id: 2, txt: "Dificulta el paso" },
    { id: 3, txt: "Peligroso o lo impide" }
  ],
  afecta: [
    { id: "peaton", txt: "Peatón" },
    { id: "silla", txt: "Silla de ruedas o carriola" },
    { id: "ciclista", txt: "Ciclista" },
    { id: "bus", txt: "Usuario de bus" },
    { id: "ninos_mayores", txt: "Niños o adultos mayores" }
  ],
  // Aliados: comercios que patrocinan una insignia de rango y dan un beneficio a quien la alcanza.
  // Se muestran discretos debajo de la insignia («Con el apoyo de…»), en Beneficios y, si traen lat/lon,
  // como pin pequeño en la capa «Aliados» del mapa (solo con zoom de barrio, apagable desde el menú). Nunca banners.
  // Ejemplo: { rango: "Guardián", nombre: "Café de la esquina", beneficio: "10 % de descuento en bebidas", zona: "Zona 1", web: "https://…", lat: 14.6349, lon: -90.5069 }
  aliados: []
};
