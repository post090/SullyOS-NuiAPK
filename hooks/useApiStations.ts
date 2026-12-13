import {useMemo} from 'react';
import {useOS} from '../context/OSContext';
import {currentStationModel,deriveStations,findActiveStation,stationSelection,type Station} from '../utils/apiStations';

export function useApiStations() {
    const {apiPresets,apiConfig,updateApiConfig,addToast}=useOS();
    const stations=useMemo(()=>deriveStations(apiPresets),[apiPresets]);
    const activeStation=findActiveStation(stations,apiConfig);
    const activeModel=currentStationModel(activeStation,apiPresets,apiConfig);
    const applyStation=(station:Station,id?:string)=>{
        const selection=stationSelection(station,apiPresets,apiConfig,id);
        if (!selection) return addToast('预设已变更，请重新选择','error');
        updateApiConfig(selection.patch);
        addToast(`已切到 ${station.name}（${selection.model.label}）`,'success');
    };
    return {stations,activeStation,activeModel,applyStation};
}
