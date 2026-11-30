import React, { useState } from 'react';
import { travelEffortLabels, type VoyageStop } from '../../utils/voyage/itinerary';
import { readStopPhotos, type VoyagePhoto } from '../../utils/voyage/photos';
import type { TripDraft } from '../../utils/voyage/letter';

function ReferencePhoto({ photo }: { photo: VoyagePhoto }) {
    const [failed, setFailed] = useState(false);
    const original = new URL(photo.imageUrl);
    const filename = original.hostname === 'upload.wikimedia.org' &&
        /^\/wikipedia\/commons\/[0-9a-f]\/[0-9a-f]{2}\/([^/]+\.(?:jpe?g|png|webp))$/i.exec(original.pathname)?.[1];
    // Commons returns the original when it is already smaller than the requested width.
    const preview = filename ? 'https://commons.wikimedia.org/wiki/Special:Redirect/file/' + filename + '?width=960' : photo.imageUrl;
    return <figure className="voyage-photo">
        {failed ? <small>图片暂时无法加载</small> :
            <img src={preview} alt={photo.caption} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)}/>}
        <figcaption>{photo.caption}<small className="voyage-meta"><span>{photo.credit}</span><a href={photo.licenseUrl} target="_blank" rel="noopener noreferrer">{photo.license}</a>
            <a href={photo.sourceUrl} target="_blank" rel="noopener noreferrer">原始作品</a>
            <a href={photo.imageUrl} target="_blank" rel="noopener noreferrer">打开图片</a></small></figcaption>
    </figure>;
}

function StopReferences({ stop }: { stop: VoyageStop }) {
    if (!stop.visuals) return null;
    // Imported approvals can predate this client or come from an edited backup.
    let visuals;
    try { visuals = readStopPhotos(stop.visuals); } catch { return <><dt>实景参考照</dt><dd>本站照片资料无效</dd></>; }
    return <><dt>实景参考照</dt><dd>{visuals.photos.length
        ? visuals.photos.map(photo => <ReferencePhoto key={photo.imageUrl} photo={photo}/>)
        : visuals.unavailableReason}</dd></>;
}

function PlanStop({ stop, sources }: { stop: VoyageStop; sources: string[] }) {
    const [open, setOpen] = useState(false);
    return <details onToggle={event => setOpen(event.currentTarget.open)}>
        <summary><span className="voyage-meta"><span>第 {stop.day} 天</span></span><strong>{stop.reviewLabel ?? stop.place}</strong></summary>
        <dl>
            <dt>当地安排</dt><dd><time>{stop.startLocal}</time> 起，约 {stop.durationMinutes} 分钟</dd>
            {stop.reviewLabel && stop.place !== stop.reviewLabel && <><dt>地点</dt><dd>{stop.place}</dd></>}
            {open && <StopReferences stop={stop}/>}
            {stop.effort && <><dt>活动强度</dt><dd>{travelEffortLabels[stop.effort]}</dd></>}
            {stop.flexibleMinutes !== undefined && <><dt>可自由安排</dt><dd>{stop.flexibleMinutes} 分钟</dd></>}
            {!!stop.availableOn?.length && <><dt>已核实可到访日期</dt><dd>{stop.availableOn.join('、')}</dd></>}
            <dt>怎么到</dt><dd>{stop.route}</dd>
            <dt>预计当地费用</dt><dd>{stop.cost}</dd>
            {!!stop.offers?.length && <><dt>可选择的消费</dt><dd><ul>{stop.offers.map(item => <li key={item.label}>{item.label}　{item.currency} {item.amount}</li>)}</ul></dd></>}
            <dt>天气与备选</dt><dd>{stop.weatherPlan}</dd>
            <dt>地点与故事</dt><dd>{stop.placeNotes}</dd>
            <dt>到站现场</dt><dd>{stop.scene}</dd>
            <dt>可以怎么选</dt><dd><ul>{stop.choices.map(choice => <li key={choice}>{choice}</li>)}</ul></dd>
            <dt>本站来源</dt><dd>{stop.sourceNumbers.map(n => {
                const url = sources[n - 1];
                return url && /^https:\/\//i.test(url) && <a key={n} href={url} target="_blank" rel="noopener noreferrer">来源 {n}</a>;
            })}</dd>
        </dl>
    </details>;
}

export default function VoyagePlanPaper({ draft, approved, archive=false }: { draft: TripDraft; approved: boolean; archive?:boolean }) {
    const { destination, outline, weather, alternatives, sources, itinerary } = draft.content;
    return <article className="voyage-paper voyage-plan">
        <small className="voyage-meta"><span>{archive ? '寄出时的存稿' : approved ? '已批准' : '待审核'}</span><span>第 {draft.version} 版</span></small>
        <h2>{destination}</h2>
        {itinerary?.estimatedBudget && <p>预计旅费　{itinerary.estimatedBudget.currency} {itinerary.estimatedBudget.amount}</p>}
        {!!itinerary?.exchangeRates?.length && <details><summary>换算依据</summary><ul>{itinerary.exchangeRates.map((r,i) => <li key={i}>
            1 {r.from} = {r.rate} {r.to}　{r.asOf}　来源 {r.sourceNumber}</li>)}</ul></details>}
        {draft.travelDates && <p className="voyage-meta"><time>{draft.travelDates.startDate}</time> 至 <time>{draft.travelDates.endDate}</time><span>{draft.travelDates.timeZone}</span></p>}
        {draft.characterFeedback && <section><h3>角色的回信</h3><p className="voyage-letter-text">{draft.characterFeedback}</p></section>}
        {draft.content.revisionBrief && <section><h3>这次怎么改</h3><p>{draft.content.revisionBrief}</p></section>}
        <p className="voyage-letter-text">{outline}</p>
        {itinerary && <section className="voyage-stops">
            <h3>分站行程</h3><small className="voyage-meta"><span>当地时间</span><span>{itinerary.timeZone}</span></small>
            {itinerary.stops.map((stop, index) => {
                const branch = itinerary.branches?.find(node => node.atStop === index);
                return <React.Fragment key={index}><PlanStop stop={stop} sources={sources}/>
                    {branch && <details className="voyage-route-insert"><summary>从这里可以怎么走</summary>
                        <h4>{branch.defaultLabel}</h4><p>{branch.defaultCondition}</p>
                        {branch.options.map(option => <section key={option.id}>
                            <h4>{option.label}</h4><p>{option.condition}</p><p>{option.impact}</p>
                            {option.stops.map((next, i) => <PlanStop key={i} stop={next} sources={sources}/>)}
                            <p>接下来怎么走　{option.rejoinRoute}</p>
                        </section>)}</details>}
                </React.Fragment>;
            })}
        </section>}
        <section className="voyage-weather"><span className="voyage-sticker voyage-weather-sticker" aria-hidden="true"/>
            <h3>天气资料</h3><p>{weather}</p><h3>天气备选</h3><p>{alternatives}</p></section>
        <h3>资料来源</h3><ul>{sources.filter(url => /^https:\/\//i.test(url)).map((url, index) =>
            <li key={index}><a href={url} target="_blank" rel="noopener noreferrer">{url}</a></li>)}</ul>
    </article>;
}
