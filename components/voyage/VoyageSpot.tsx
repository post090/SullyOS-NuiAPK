import React from 'react';

type Subject = 'suitcase' | 'camera' | 'map' | 'compass' | 'balloon' | 'plane' | 'pin' | 'postcard' | 'notebook' | 'sailboat';

export default function VoyageSpot({ subject, className = '' }: { subject: Subject; className?: string }) {
    return <span aria-hidden="true" className={`voyage-spot ${className}`.trim()} data-spot={subject}/>;
}
