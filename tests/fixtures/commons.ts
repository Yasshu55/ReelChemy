// Pages as the API of Wikimedia Commons describes them.
interface Change {
  name?: string;
  licence?: string;
  mime?: string;
  width?: number;
  height?: number;
  size?: number;
  duration?: number;
  thumb?: string;
  page?: string;
  derivatives?: object[];
}
const FILES = "https://upload.wikimedia.org/wikipedia/commons";

const info = ({ name = "A.jpg", licence = "CC BY 4.0", mime = "image/jpeg", width = 4_000, height = 3_000, size = 5_000_000, page }: Change) => ({
  mime, width, height, size, url: `${FILES}/${name}`, descriptionurl: page ?? `https://commons.wikimedia.org/wiki/File:${name}`,
  extmetadata: { LicenseShortName: { value: licence, source: "commons-desc-page", hidden: "" }, Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:Ann">Ann  Lee</a>' } },
});

export const commonsFile = (change: Change = {}) => {
  const { name = "A.jpg", thumb } = change;
  return { ns: 6, title: `File:${name}`, imageinfo: [{ ...info(change), thumburl: thumb ?? `${FILES}/thumb/${name}/1280px-${name}` }] };
};

export const commonsVideo = (change: Change = {}) => {
  const all = { name: "V.webm", mime: "video/webm", width: 1_920, height: 1_080, duration: 9, derivatives: [], ...change };
  const { name, duration, derivatives, thumb } = all;
  return { ns: 6, title: `File:${name}`, videoinfo: [{ ...info(all), duration, derivatives, thumburl: thumb ?? `${FILES}/thumb/${name}/500px--${name}.jpg` }] };
};
