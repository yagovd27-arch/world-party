-- Lugar del evento cuando no es el local habitual del club, y su link de Google Maps.
alter table events add column if not exists venue text;
alter table events add column if not exists map_url text;
-- Descuento por entrada propio de un código de PR (null = el que tenga cada tipo de entrada del evento).
alter table club_promoters add column if not exists discount int check (discount >= 0);
-- LA DESGRACIA: el mapa exacto.
update events set map_url = 'https://www.google.com/maps/place/Sidneyland+Hill+Retreat/@28.2936564,77.1644856,17z/data=!3m1!4b1!4m9!3m8!1s0x390d27001375c097:0x7df569e1a6ac9b9d!5m2!4m1!1i2!8m2!3d28.2936517!4d77.1670605!16s%2Fg%2F11ymh_6z74'
  where id = '12013bf7-f842-4da3-95f5-c0243f87dcfc';
